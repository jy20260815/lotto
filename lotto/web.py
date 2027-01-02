import hashlib
import re
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from fastapi.responses import JSONResponse

from . import admin, honors, pension

from .ai_picks import recommendations, scoreboard, with_ai_results
from .analysis import summarize
from .backtest import run_backtest
from .check import check_tickets, get_draw, recent_draws, ticket_history
from .picks import StoreError, device_picks, open_round, replace_picks, round_summary
from .simulate import simulate_purchases
from .stats import DEFAULT_RECENT_WINDOW
from .generate import (
    MAX_SUM,
    MIN_SUM,
    VALID_RULES,
    Constraints,
    GenerationError,
    generate_combination,
    generate_combinations,
    load_snapshot,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(title="AI 복권 연구소")
app.include_router(admin.router)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.middleware("http")
async def revalidate_ui_files(request, call_next):
    """화면 파일은 브라우저가 매번 최신인지 확인하게 한다 (바뀌지 않았으면 ETag로 캐시 재사용).
    이게 없으면 업데이트 후에도 브라우저가 옛 app.js를 계속 쓸 수 있다."""
    response = await call_next(request)
    path = request.url.path
    if path in ("/", "/pension", "/sw.js") or path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response

CATEGORY_LABELS = {
    "independent": "독립 50:50 방식",
    "fixed": "고정 1:1 방식",
    "all_high": "고빈도만",
    "all_low": "저빈도만",
    "biased": f"최근 {DEFAULT_RECENT_WINDOW}회 빈도 기준",
    "unpopular": "비인기 조합",
}


def _parse_numbers(raw: str, field: str) -> set[int]:
    if not raw.strip():
        return set()
    try:
        return {int(part) for part in raw.split(",") if part.strip()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"{field}는 쉼표로 구분한 숫자여야 합니다") from exc


def _constraints(
    include: str = "",
    exclude: str = "",
    pool: str = "",
    odd: int | None = None,
    sum_min: int = MIN_SUM,
    sum_max: int = MAX_SUM,
) -> Constraints:
    """번호 생성과 백테스트가 같이 쓰는 세부 조건 쿼리 파라미터."""
    constraints = Constraints(
        include=_parse_numbers(include, "include"),
        exclude=_parse_numbers(exclude, "exclude"),
        pool=_parse_numbers(pool, "pool"),
        odd_count=odd,
        sum_min=sum_min,
        sum_max=sum_max,
    )
    try:
        constraints.validate()
    except GenerationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return constraints


def _load_snapshot_or_503():
    try:
        return load_snapshot()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


def _page(product: str) -> HTMLResponse:
    """공통 머리글과 메뉴를 공유하고 각 복권에 필요한 화면과 스크립트만 보낸다."""
    is_pension = product == "pension"
    scripts = (
        ("pension-rules.js", "pension-forecast.js", "pension-analysis.js", "pension.js")
        if is_pension else ("personal.js", "app.js")
    )
    styles = ("pension.css",) if is_pension else ()
    digest = hashlib.sha256()
    for name in ("app.css", "common.js", *scripts, *styles):
        digest.update((STATIC_DIR / name).read_bytes())
    html = (STATIC_DIR / "shell.html").read_text(encoding="utf-8")
    body = (STATIC_DIR / ("pension.html" if is_pension else "index.html")).read_text(encoding="utf-8")
    hero, rest = body.split("<!-- PANELS -->")
    panels, _, extra = rest.partition("<!-- EXTRA -->")
    for slot, value in {
        "PRODUCT": product,
        "LOTTO": "" if is_pension else 'aria-current="page"',
        "PENSION": 'aria-current="page"' if is_pension else "",
        "HERO": hero, "PANELS": panels, "EXTRA": extra,
        "STYLES": "\n".join(f'<link rel="stylesheet" href="/static/{s}?v=dev">' for s in styles),
        "SCRIPTS": "\n".join(f'<script src="/static/{s}?v=dev"></script>' for s in scripts),
    }.items():
        html = html.replace(f"@@{slot}@@", value)
    return HTMLResponse(html.replace("?v=dev", "?v=" + digest.hexdigest()[:10]))


@app.get("/", include_in_schema=False)
def index() -> HTMLResponse:
    return _page("lotto")


@app.get("/pension", include_in_schema=False)
def pension_page() -> HTMLResponse:
    return _page("pension")


@app.get("/api/pension")
def pension_data() -> JSONResponse:
    return JSONResponse(pension.snapshot(), headers={"Cache-Control": "no-store"})


# 서비스 워커는 사이트 전체("/")를 맡아야 앱 설치가 되므로 /static이 아니라 루트 경로로 내보낸다.
@app.get("/sw.js", include_in_schema=False)
def service_worker() -> FileResponse:
    return FileResponse(STATIC_DIR / "sw.js", media_type="text/javascript")


# 외부 모니터(UptimeRobot)가 5분마다 찔러 Render 무료 서버가 잠들지 않게 함. HEAD로 오는 경우도 받음.
@app.api_route("/healthz", methods=["GET", "HEAD"], include_in_schema=False)
def healthz() -> dict:
    return {"ok": True}


@app.get("/api/generate")
def api_generate(
    rule: str = "independent",
    count: int = 5,
    constraints: Constraints = Depends(_constraints),
) -> dict:
    if rule not in VALID_RULES:
        raise HTTPException(status_code=400, detail=f"rule은 {', '.join(VALID_RULES)} 중 하나여야 합니다")
    if not (1 <= count <= 20):
        raise HTTPException(status_code=400, detail="count는 1~20 사이여야 합니다")
    snapshot = _load_snapshot_or_503()
    try:
        combinations = generate_combinations(rule, count, snapshot, constraints)
    except GenerationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"slot_rule": rule, "combinations": combinations}


@app.get("/api/weekly")
def api_weekly() -> dict:
    """카테고리(6종)마다 조합을 하나씩 뽑아 '이번주 로또번호'로 제시한다."""
    snapshot = _load_snapshot_or_503()
    picks = []
    for rule in VALID_RULES:
        result = generate_combination(rule, snapshot)
        result["label"] = CATEGORY_LABELS[rule]
        picks.append(result)
    return {"picks": picks}


@app.get("/api/ai-scoreboard")
def api_ai_scoreboard() -> dict:
    """Claude와 GPT의 역대 추천 성적과 회차별 대조 결과."""
    return scoreboard()


@app.get("/api/draws")
def api_draws(limit: int = 10) -> dict:
    if not (1 <= limit <= 100):
        raise HTTPException(status_code=400, detail="limit은 1~100 사이여야 합니다")
    return {"draws": recent_draws(limit)}


@app.get("/api/draws/latest")
def api_latest_draw() -> dict:
    draw = get_draw()
    if draw is None:
        raise HTTPException(status_code=503, detail="수집된 회차가 없습니다. 먼저 데이터 수집을 실행하세요.")
    return with_ai_results(draw)


@app.get("/api/draws/{round_no}")
def api_draw(round_no: int) -> dict:
    draw = get_draw(round_no)
    if draw is None:
        raise HTTPException(status_code=404, detail=f"{round_no}회 결과가 없습니다")
    return with_ai_results(draw)


class CheckRequest(BaseModel):
    tickets: list[list[int]]
    round: int | None = None


class TicketsRequest(BaseModel):
    tickets: list[list[int]]


def _validate_tickets(tickets: list[list[int]], min_count: int = 1) -> None:
    if not (min_count <= len(tickets) <= 50):
        raise HTTPException(status_code=400, detail=f"조합은 {min_count}~50개여야 합니다")
    for numbers in tickets:
        if len(numbers) != 6 or len(set(numbers)) != 6 or not all(1 <= n <= 45 for n in numbers):
            raise HTTPException(status_code=400, detail="각 조합은 1~45 사이의 서로 다른 번호 6개여야 합니다")


@app.post("/api/check")
def api_check(req: CheckRequest) -> dict:
    _validate_tickets(req.tickets)
    draw = get_draw(req.round)
    if draw is None:
        detail = f"{req.round}회 결과가 없습니다" if req.round else "수집된 회차가 없습니다"
        raise HTTPException(status_code=404, detail=detail)
    return {"draw": draw, "results": check_tickets(req.tickets, draw)}


@app.post("/api/history")
def api_history(req: TicketsRequest) -> dict:
    """조합마다 역대 모든 회차에 샀다면 몇 번 당첨됐을지와 최고 일치 기록."""
    _validate_tickets(req.tickets)
    return ticket_history(req.tickets)


CLIENT_ID = re.compile(r"[A-Za-z0-9-]{8,64}")


class PicksRequest(BaseModel):
    client_id: str
    numbers: list[list[int]]
    source: Literal["today", "cart"] = "today"
    round: int | None = Field(default=None, gt=0, strict=True)


def _open_round() -> tuple[int, str]:
    latest = get_draw()
    if latest is None:
        raise HTTPException(status_code=503, detail="수집된 회차가 없습니다.")
    round_no, closes_at = open_round(latest)
    return round_no, closes_at.isoformat()


@app.get("/api/picks/round")
def api_picks_round() -> dict:
    """지금 오늘의 번호로 고르면 들어가는 회차와 판매 마감 시각(토 20:00 KST). 회차가 바뀌면 화면이 오늘의 번호를 비운다."""
    round_no, closes_at = _open_round()
    return {"round": round_no, "closes_at": closes_at, "ai_picks": recommendations(round_no)}


@app.put("/api/picks")
def api_put_picks(req: PicksRequest) -> dict:
    """열린 회차의 오늘의 번호 또는 장바구니 집계 목록을 교체한다. 0개면 해당 목록만 해제."""
    if not CLIENT_ID.fullmatch(req.client_id):
        raise HTTPException(status_code=400, detail="기기 식별자가 올바르지 않습니다")
    _validate_tickets(req.numbers, min_count=0)
    round_no, _ = _open_round()
    # 이전 버전은 회차를 보내지 않는다. 지정된 회차가 다르면 빈 목록으로도 덮어쓰지 않는다.
    if req.round is not None and req.round != round_no:
        raise HTTPException(
            status_code=409,
            detail=f"현재 접수 회차는 {round_no}회입니다. 회차와 번호를 확인한 뒤 다시 저장해 주세요.",
        )
    try:
        count = replace_picks(req.client_id, round_no, req.numbers, cart=req.source == "cart")
    except StoreError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"round": round_no, "count": count}


class MyPicksRequest(BaseModel):
    client_id: str
    round: int


@app.post("/api/picks/mine")
def api_my_picks(req: MyPicksRequest) -> dict:
    """이 기기가 그 회차에 고른 오늘의 번호. 기기 식별자가 주소(접속 기록)에 남지 않게 본문으로 받는다."""
    if not CLIENT_ID.fullmatch(req.client_id):
        raise HTTPException(status_code=400, detail="기기 식별자가 올바르지 않습니다")
    try:
        return {"round": req.round, "numbers": device_picks(req.client_id, req.round)}
    except StoreError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/picks/results")
def api_picks_results(round: int | None = None) -> dict:
    """그 회차 이용자들의 오늘의 번호 집계. 발표된 회차면 등수별 당첨 조합 수. 기본은 최신 발표 회차."""
    if round is None:
        latest = get_draw()
        if latest is None:
            raise HTTPException(status_code=503, detail="수집된 회차가 없습니다.")
        round = latest["round"]
    try:
        return round_summary(round)
    except StoreError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


class Device(BaseModel):
    client_id: str = Field(pattern=r"^[A-Za-z0-9-]{8,64}$")


class Visibility(Device):
    enabled: bool


class Proof(Device):
    round: int
    rank: int = Field(ge=1, le=5)
    photo: str = Field(max_length=2_000_000)


@app.exception_handler(StoreError)
async def unavailable(request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=503)


@app.get("/api/honors")
def public_history():
    return honors.records()


@app.post("/api/honors/mine")
def my_history(req: Device):
    return honors.records(req.client_id)


@app.put("/api/honors/visibility")
def visibility(req: Visibility):
    return {"code": honors.set_public(req.client_id, req.enabled)}


@app.post("/api/honors/proof")
def proof(req: Proof):
    try:
        if not honors.submit(req.client_id, req.round, req.rank, req.photo):
            raise HTTPException(409, "공개 설정과 기존 인증 상태를 확인해 주세요.")
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"status": "pending"}


@app.get("/api/stats")
def api_stats(window: int = 0) -> dict:
    """window=0이면 전체 회차, 양수면 최근 window회차 기준."""
    if window < 0:
        raise HTTPException(status_code=400, detail="window는 0 이상이어야 합니다")
    try:
        return summarize(window or None)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/backtest")
def api_backtest(
    rounds: int = 100,
    tickets: int = 5,
    seed: int | None = None,
    constraints: Constraints = Depends(_constraints),
) -> dict:
    """세부 조건이 하나라도 있으면 그 조건으로 만든 조합("custom")도 같이 검증한다."""
    if not (10 <= rounds <= 300):
        raise HTTPException(status_code=400, detail="rounds는 10~300 사이여야 합니다")
    if not (1 <= tickets <= 10):
        raise HTTPException(status_code=400, detail="tickets는 1~10 사이여야 합니다")
    try:
        return run_backtest(rounds, tickets, seed, None if constraints.is_empty else constraints)
    except GenerationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/simulate")
def api_simulate(rounds: int = 10, seed: int | None = None) -> dict:
    """최근 rounds회차마다 무작위 번호를 5장~1000만 장씩 샀을 때 등수별 당첨 장수."""
    if not (1 <= rounds <= 10):
        raise HTTPException(status_code=400, detail="rounds는 1~10 사이여야 합니다")
    try:
        return simulate_purchases(rounds, seed)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
