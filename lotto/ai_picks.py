"""모델이 추첨 전에 직접 고른 조합만 회차별로 공개한다."""

import json
import logging
from pathlib import Path

from .check import RANK_LABELS, all_draws, check_tickets

PICKS_FILE = Path(__file__).resolve().parent.parent / "data" / "ai_picks.json"
MODELS = ("Claude", "GPT")
logger = logging.getLogger(__name__)


def _read_records() -> dict:
    try:
        records = json.loads(PICKS_FILE.read_text(encoding="utf-8"))
        if not isinstance(records, dict):
            raise ValueError("회차별 목록이 필요합니다")
        return records
    except (OSError, ValueError) as exc:
        logger.warning("AI 추천 파일 오류: %s", exc)
        return {}


def _for_round(records: dict, round_no: int) -> list[dict]:
    """한 모델의 자료라도 잘못되면 해당 회차 전체를 제외한다."""
    try:
        record = records.get(str(round_no))
        if record is None:
            return []
        picks = []
        for model in MODELS:
            numbers = record[model]["numbers"]
            reason = record[model]["reason"]
            if not (
                isinstance(numbers, list)
                and len(numbers) == 6
                and all(type(n) is int and 1 <= n <= 45 for n in numbers)
                and len(set(numbers)) == 6
                and isinstance(reason, str)
                and reason.strip()
            ):
                raise ValueError(f"{model} 번호나 설명을 확인하세요")
            picks.append({"model": model, "numbers": sorted(numbers), "reason": reason.strip()})
        return picks
    except (ValueError, KeyError, TypeError) as exc:
        logger.warning("%s회 AI 추천 자료 오류: %s", round_no, exc)
        return []


def recommendations(round_no: int) -> list[dict]:
    return _for_round(_read_records(), round_no)


def _ai_results(draw: dict, picks: list[dict]) -> list[dict]:
    results = check_tickets([pick["numbers"] for pick in picks], draw)
    return [
        {"model": pick["model"], **result} for pick, result in zip(picks, results, strict=True)
    ]


def with_ai_results(draw: dict) -> dict:
    """실제 당첨 번호가 있는 회차만 대조한다. 이용자 집계에는 저장하지 않는다."""
    return {**draw, "ai_results": _ai_results(draw, recommendations(draw["round"]))}


def scoreboard() -> dict:
    """두 모델의 추천과 추첨 결과가 모두 있는 회차만 최근순으로 대조한다."""
    records = _read_records()
    models = {
        model: {
            "model": model, "wins": 0, "best_rank": None,
            "ranks": dict.fromkeys(RANK_LABELS, 0), "matches": 0,
        }
        for model in MODELS
    }
    history = []
    # 추첨 DB를 기준으로 순회하여 아직 결과가 없는 조합은 공개하지 않는다.
    for draw in reversed(all_draws()):
        picks = _for_round(records, draw["round"])
        if not picks:
            continue
        results = _ai_results(draw, picks)
        history.append({
            "round": draw["round"], "draw_date": draw["draw_date"], "ai_results": results,
        })
        for result in results:
            stats = models[result["model"]]
            stats["matches"] += len(result["matched"])
            rank = result["rank"]
            if rank is not None:
                stats["wins"] += 1
                stats["ranks"][rank] += 1
                if stats["best_rank"] is None or rank < stats["best_rank"]:
                    stats["best_rank"] = rank
    return {"rounds": len(history), "models": list(models.values()), "history": history}
