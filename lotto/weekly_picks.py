"""다음 판매 회차의 공식 추천 준비. 인수가 없으면 읽기만 하고 --append --round N은 JSON을 표준입력으로 받는다."""

import argparse
import json
import os
import sqlite3
import sys
from collections import Counter
from contextlib import closing
from datetime import date, datetime, timedelta

from .ai_picks import MODELS, PICKS_FILE
from .db import DB_PATH
from .picks import KST, open_round

FIRST_ROUND = 1262
FIRST_OPEN_DATE = date(2027, 1, 30)  # 1262회가 열리는 토요일
WINDOW = 20


def _unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON 키가 중복됩니다.")
    return result


def _numbers(values):
    if not (
        isinstance(values, list) and len(values) == 6
        and all(type(n) is int and 1 <= n <= 45 for n in values)
        and len(set(values)) == 6
    ):
        raise ValueError("번호는 1~45 사이의 서로 다른 정수 6개여야 합니다.")
    return sorted(values)


def _validate(record):
    if not isinstance(record, dict) or record.keys() != set(MODELS):
        raise ValueError("Claude와 GPT 추천이 한 조합씩 필요합니다.")
    picks = {}
    for model in MODELS:
        item = record[model]
        if not isinstance(item, dict) or item.keys() != {"numbers", "reason"}:
            raise ValueError(f"{model} 번호와 설명을 확인하세요.")
        reason = item["reason"]
        if not isinstance(reason, str) or not reason.strip() or not reason.isprintable():
            raise ValueError(f"{model} 설명은 비어 있지 않은 한 줄이어야 합니다.")
        picks[model] = {"numbers": _numbers(item["numbers"]), "reason": reason.strip()}
    if picks["GPT"]["numbers"] == picks["Claude"]["numbers"]:
        raise ValueError("두 모델이 같은 조합을 선정했습니다.")
    return picks


def _upcoming():
    # 없는 DB를 빈 파일로 생성하지 않는다. 보너스 번호는 분석에서 제외한다.
    with closing(sqlite3.connect(DB_PATH.as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT round, draw_date, num1, num2, num3, num4, num5, num6 "
            "FROM draws ORDER BY round DESC LIMIT ?", (WINDOW,)
        ).fetchall()
    if len(rows) != WINDOW:
        raise ValueError(f"최근 {WINDOW}회 데이터가 부족합니다.")
    current, opens = open_round(dict(rows[0]), datetime.now(KST))
    if current != rows[0]["round"] + 1:
        raise ValueError("직전 추첨 결과를 확인할 수 없습니다. DB를 갱신하세요.")
    if current + 1 != FIRST_ROUND + (opens.date() - FIRST_OPEN_DATE).days // 7:
        raise ValueError("회차와 판매 일정이 맞지 않습니다.")
    counts = Counter()
    odd_counts = Counter()
    sums = []
    for i, row in enumerate(rows, 1):
        expected_date = opens.date() - timedelta(weeks=i)
        if row["round"] != current - i or date.fromisoformat(row["draw_date"]) != expected_date:
            raise ValueError("최근 회차 번호와 추첨 날짜가 이어지지 않습니다.")
        numbers = _numbers(list(row[2:]))
        counts.update(numbers)
        odd_counts[sum(n % 2 for n in numbers)] += 1
        sums.append(sum(numbers))
    return current + 1, opens, {
        "from_round": rows[-1]["round"], "to_round": rows[0]["round"],
        "last_numbers": list(rows[0][2:]),
        "frequency": {n: counts[n] for n in range(1, 46)},
        "odd_count_distribution": {n: odd_counts[n] for n in range(7)},
        "average_sum": sum(sums) / len(sums),
    }


def _prepare(raw):
    records = json.loads(raw, object_pairs_hook=_unique_keys)
    if not isinstance(records, dict) or not records:
        raise ValueError("기존 회차 기록이 없습니다.")
    for key, record in records.items():
        if not key.isdecimal() or int(key) <= 0 or str(int(key)) != key:
            raise ValueError("기존 회차 번호를 확인하세요.")
        _validate(record)
    target, opens, summary = _upcoming()
    result = {"round": target, "opens_at": opens.isoformat()}
    if str(target) in records or target < FIRST_ROUND:
        return {**result, "status": "skip"}
    if target <= max(map(int, records)):
        raise ValueError("이미 등록한 회차보다 앞선 기록을 추가할 수 없습니다.")
    return {**result, "status": "ready", "summary": summary}


def _extend(raw, target, picks):
    # 기존 파일의 번호 배열은 한 줄이므로 기존 회차 전체를 재포맷하지 않는다.
    newline = "\r\n" if b"\r\n" in raw else "\n"
    lines = [",", f'  "{target}": {{']
    for model, item in picks.items():
        lines.extend([
            f'    "{model}": {{',
            f'      "numbers": {json.dumps(item["numbers"])},',
            f'      "reason": {json.dumps(item["reason"], ensure_ascii=False)}',
            "    },",
        ])
    lines[-1] = "    }"
    lines.extend(["  }", "}", ""])
    return raw.rstrip()[:-1].rstrip() + newline.join(lines).encode("utf-8")


def append(target, record):
    picks = _validate(record)
    # 같은 디렉터리에 배타적으로 생성하여 두 실행이 서로의 결과를 덮어쓰지 않게 한다.
    temp = PICKS_FILE.with_suffix(".json.new")
    stream = temp.open("xb")
    try:
        with stream:
            raw = PICKS_FILE.read_bytes()
            plan = _prepare(raw)
            if plan["status"] != "ready" or target != plan["round"]:
                raise ValueError("다음 판매 회차의 미등록 번호만 추가할 수 있습니다.")
            stream.write(_extend(raw, target, picks))
            stream.flush()
            os.fsync(stream.fileno())
        if PICKS_FILE.read_bytes() != raw or datetime.now(KST) >= datetime.fromisoformat(plan["opens_at"]):
            raise ValueError("기록이 변경되었거나 대상 회차가 이미 열렸습니다.")
        os.replace(temp, PICKS_FILE)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
    return {"status": "appended", "round": target}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--append", action="store_true")
    parser.add_argument("--round", type=int)
    args = parser.parse_args()
    if args.append != (args.round is not None):
        parser.error("--append와 --round N을 함께 지정하세요.")
    try:
        if args.append:
            result = append(args.round, json.loads(sys.stdin.buffer.read(), object_pairs_hook=_unique_keys))
        else:
            result = _prepare(PICKS_FILE.read_bytes())
    except (OSError, ValueError, sqlite3.Error) as exc:
        print(f"공식 추천 중단: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
