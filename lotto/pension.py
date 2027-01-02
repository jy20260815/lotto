"""연금복권720+의 번호 선택 회차, 발표된 추첨 결과와 공식 대결."""

import json
import logging
from datetime import datetime, time, timedelta
from pathlib import Path

from .pension_draws import DRAW_TIME, FIRST_DRAW, load_draws
from .picks import KST

PICKS_FILE = Path(__file__).resolve().parent.parent / "data" / "pension_ai.json"
MODELS = ("Claude", "GPT")
INITIAL_ROUND = 349
FIRST_CLOSE = datetime.combine(FIRST_DRAW, time(17), KST)
FIRST_DRAW_AT = datetime.combine(FIRST_DRAW, DRAW_TIME, KST)
WEEK = timedelta(weeks=1)
logger = logging.getLogger(__name__)


def open_round(now: datetime) -> tuple[int, datetime]:
    """목요일 인터넷 판매 마감부터 다음 회차 번호를 고를 수 있다."""
    round_no = max(1, (now - FIRST_CLOSE) // WEEK + 2)
    return round_no, FIRST_CLOSE + (round_no - 1) * WEEK


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("연금복권 추천 JSON에 중복된 키가 있습니다.")
    return result


def valid_ticket(group, number) -> bool:
    return (
        type(group) is int and 1 <= group <= 5
        and isinstance(number, str) and len(number) == 6 and number.isascii() and number.isdigit()
    )


def validate_picks(record: dict, *, round_no: int | None = None) -> dict:
    # 최초 공개분에 한해 기존 GPT 한 건을 허용한다. 새로 제출할 때는 항상 두 건이다.
    single = round_no == INITIAL_ROUND and isinstance(record, dict) and record.keys() == {"GPT"}
    models = ("GPT",) if single else MODELS
    if not isinstance(record, dict) or record.keys() != set(models):
        raise ValueError("Claude와 GPT의 공식 번호가 각각 하나씩 필요합니다.")
    picks = {}
    for model in models:
        item = record[model]
        if not isinstance(item, dict) or item.keys() != {"group", "number", "reason"}:
            raise ValueError(f"{model} 조, 번호, 설명을 확인하세요.")
        if not valid_ticket(item["group"], item["number"]):
            raise ValueError(f"{model} 추천은 1~5조 정수와 여섯 자리 숫자 문자열이어야 합니다.")
        reason = item["reason"]
        if not isinstance(reason, str) or not reason.strip() or not reason.isprintable():
            raise ValueError(f"{model} 설명은 비어 있지 않은 한 줄이어야 합니다.")
        picks[model] = {**item, "reason": reason.strip()}
    if len({(item["group"], item["number"]) for item in picks.values()}) != len(models):
        raise ValueError("두 모델이 같은 조와 번호를 골랐습니다.")
    return picks


def _picks_for(records: dict, round_no: int) -> list[dict]:
    if str(round_no) not in records:
        return []
    try:
        picks = validate_picks(records[str(round_no)], round_no=round_no)
    except ValueError as exc:
        logger.warning("연금복권 %s회 추천 제외: %s", round_no, exc)
        return []
    return [{"model": model, **item} for model, item in picks.items()]


def snapshot(now: datetime | None = None) -> dict:
    now = now or datetime.now(KST)
    round_no, closes_at = open_round(now)
    # 17시 전환 직후에는 마감된 회차도 추첨 전이다. 추첨 후에는 실제 자료가 있어야 집계한다.
    last_due = (now - FIRST_DRAW_AT) // WEEK + 1
    try:
        draws = [d for d in load_draws() if d["round"] <= last_due]
    except (OSError, ValueError) as exc:
        logger.warning("연금복권 추첨 자료 오류: %s", exc)
        draws = []
    try:
        records = json.loads(PICKS_FILE.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
        if not isinstance(records, dict):
            raise ValueError("회차별 공식 추천 정보가 필요합니다.")
    except (OSError, ValueError) as exc:
        logger.warning("연금복권 추천 자료 오류: %s", exc)
        records = {}
    history, unscored = [], []
    published = {d["round"] for d in draws}
    for closed in range(round_no - 1, 0, -1):
        picks = _picks_for(records, closed)
        if not picks:
            continue
        # 마감 후 결과를 기다리는 번호와 단독 추천도 조회할 수 있게 남긴다.
        scored = closed in published and len(picks) == len(MODELS)
        target = history if scored else unscored
        target.append({"round": closed, "picks": picks})
    return {
        "round": round_no, "closes_at": closes_at.isoformat(), "draws": draws,
        "picks": _picks_for(records, round_no), "history": history, "unscored": unscored,
    }
