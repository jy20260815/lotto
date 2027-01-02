"""동행복권 연금복권720+ 회차별 당첨번호를 검증해 새 회차만 추가한다."""

import json
import os
import re
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

import requests

from .fetch import _get_with_retry
from .picks import KST

DRAW_FILE = Path(__file__).resolve().parent.parent / "data" / "pension_draws.json"
FIRST_DRAW = date(2020, 5, 7)
DRAW_TIME = time(19, 5)
RESULT_PAGE = "https://www.dhlottery.co.kr/pt720/winNumber"
RESULT_API = "https://www.dhlottery.co.kr/pt720/selectPstPt720Info.do"


def _draw_date(round_no: int) -> date:
    return FIRST_DRAW + timedelta(weeks=round_no - 1)


def _number(value) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9]{6}", value) is not None


def _validate(draws: list[dict], start: int = 1) -> list[dict]:
    if not isinstance(draws, list) or not draws:
        raise ValueError("연금복권 추첨 기록이 없습니다.")
    for n, draw in enumerate(draws, start):
        if not (
            isinstance(draw, dict)
            and type(draw.get("round")) is int and draw["round"] == n
            and draw.get("draw_date") == _draw_date(n).isoformat()
            and type(draw.get("group")) is int and 1 <= draw["group"] <= 5
            and _number(draw.get("number")) and _number(draw.get("bonus"))
            and draw["number"] != draw["bonus"]
        ):
            raise ValueError(f"연금복권 {n}회 기록이 빠졌거나 잘못되었습니다.")
    return draws


def load_draws() -> list[dict]:
    """첫 회부터 오름차순으로 읽는다. 본번호와 보너스의 앞자리 0을 보존한다."""
    return _validate(json.loads(DRAW_FILE.read_text(encoding="utf-8")))


def _parse(rows: list[dict], start: int, end: int) -> list[dict]:
    # 공식 회차별 조회에서 psltSn 1은 1등, 8은 조가 없는 보너스다.
    if not isinstance(rows, list):
        raise ValueError("동행복권 응답 형식을 확인하세요.")
    draws = {n: {"round": n, "draw_date": _draw_date(n).isoformat()} for n in range(start, end + 1)}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("추첨 결과 형식이 잘못되었습니다.")
        rank = row.get("psltSn")
        if rank not in (1, 8):
            continue
        n = row.get("psltEpsd")
        if (type(n) is not int or n not in draws or type(rank) is not int
                or row.get("psltRflYmd") != _draw_date(n).strftime("%Y%m%d")):
            raise ValueError("동행복권의 회차 또는 추첨일이 조회 범위와 맞지 않습니다.")
        draw = draws[n]
        key = "number" if rank == 1 else "bonus"
        if key in draw:
            raise ValueError(f"{n}회 {key} 기록이 중복됩니다.")
        draw[key] = row.get("wnRnkVl")
        if rank == 1:
            group = row.get("wnBndNo")
            if group not in ("1", "2", "3", "4", "5"):
                raise ValueError(f"{n}회 당첨 조를 확인하세요.")
            draw["group"] = int(group)
    return _validate(list(draws.values()), start)


def fetch_draws(start: int, end: int) -> list[dict]:
    """공개 회차별 조회 화면과 같은 범위 요청으로 결과를 한 번에 받는다."""
    with requests.Session() as session:
        _get_with_retry(session, RESULT_PAGE)
        response = _get_with_retry(
            session, RESULT_API,
            params={"srchStrPsltEpsd": start, "srchEndPsltEpsd": end},
            headers={"Referer": RESULT_PAGE, "X-Requested-With": "XMLHttpRequest"},
        )
        try:
            rows = response.json()["data"]["result"]
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError("동행복권의 연금복권 결과를 읽을 수 없습니다.") from exc
    return _parse(rows, start, end)


def update(now: datetime | None = None) -> int:
    """가장 최근 추첨까지 모두 확인된 경우에만 교체한다. 반환값은 추가된 회차 수다."""
    now = (now or datetime.now(KST)).astimezone(KST)
    first = datetime.combine(FIRST_DRAW, DRAW_TIME, KST)
    latest = (now - first).days // 7 + 1
    old = load_draws() if DRAW_FILE.exists() else []
    if latest <= len(old):
        return 0
    new = fetch_draws(len(old) + 1, latest)
    complete = _validate(old + new)
    if len(complete) != latest:
        raise ValueError(f"{latest}회 결과가 아직 반영되지 않았습니다.")

    # 같은 폴더에 먼저 기록해 다운로드 실패나 정전으로 원본이 잘리지 않게 한다.
    temp = DRAW_FILE.with_suffix(".json.new")
    stream = temp.open("x", encoding="utf-8", newline="\n")
    try:
        with stream:
            stream.write("[\n" + ",\n".join("  " + json.dumps(row, sort_keys=True) for row in complete) + "\n]\n")
            stream.flush()
            os.fsync(stream.fileno())
        if (load_draws() if DRAW_FILE.exists() else []) != old:
            raise ValueError("저장 중 기존 회차 기록이 변경되었습니다.")
        os.replace(temp, DRAW_FILE)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
    return len(new)


def main() -> int:
    try:
        count = update()
        last = load_draws()[-1]
        print(f"연금복권720+ {count}회 추가, 최신 {last['round']}회 ({last['draw_date']})")
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"연금복권 갱신 중단: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
