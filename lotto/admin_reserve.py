"""관리자에게만 제공하는 다음 12회 공식 추천 현황. 추첨 자료는 조회하지 않는다."""

from datetime import datetime
from pathlib import Path

from . import pension, reserve, weekly_picks
from .picks import KST


def _product(product: str, path: Path, now: datetime) -> dict:
    current, closes = reserve._calendar(product, now)
    records = reserve._records(path.read_bytes(), product, existing=True)
    rounds = []
    for offset in range(reserve.HORIZON):
        number = current + offset + 1
        opens = closes + offset * reserve.WEEK
        record = records.get(number, {})
        rounds.append({
            "round": number,
            "opens_at": opens.isoformat(),
            "closes_at": (opens + reserve.WEEK).isoformat(),
            "picks": [{"model": model, **record[model]} for model in ("GPT", "Claude") if model in record],
        })
    return {"current": current, "closes_at": closes.isoformat(), "rounds": rounds}


def snapshot(now: datetime | None = None) -> dict:
    """두 상품을 같은 시각 기준으로 읽는다. 시간대가 없는 입력은 한국 시각으로 본다."""
    now = now or datetime.now(KST)
    now = now.astimezone(KST) if now.tzinfo else now.replace(tzinfo=KST)
    return {
        "as_of": now.isoformat(),
        "products": {
            "lotto": _product("lotto", weekly_picks.PICKS_FILE, now),
            "pension": _product("pension", pension.PICKS_FILE, now),
        },
    }
