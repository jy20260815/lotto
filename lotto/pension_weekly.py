"""다음 연금복권 공식 대결 조회. --append --round N은 표준 입력의 JSON을 검증해 추가한다."""

import argparse
import json
import os
import sys
from collections import Counter
from datetime import datetime

from . import pension
from .picks import KST

WINDOW = 20
FIRST_AUTO_ROUND = pension.INITIAL_ROUND + 1


def _summary(current: int, closes_at: datetime) -> dict:
    rows = pension.load_draws()[-WINDOW:]
    if len(rows) != WINDOW:
        raise ValueError(f"연금복권 최근 {WINDOW}회 자료가 부족합니다.")
    groups = Counter()
    positions = [Counter() for _ in range(6)]
    repeated = 0
    for i, row in enumerate(reversed(rows), 1):
        expected = (closes_at - i * pension.WEEK).date().isoformat()
        if row["round"] != current - i or row["draw_date"] != expected:
            raise ValueError("연금복권 최근 추첨 자료가 최신 회차까지 이어지는지 확인하세요.")
        if not pension.valid_ticket(row["group"], row["number"]):
            raise ValueError("연금복권 당첨 조와 여섯 자리 번호를 확인하세요.")
        groups[row["group"]] += 1
        for pos, digit in enumerate(row["number"]):
            positions[pos][digit] += 1
        if len(set(row["number"])) < 6:
            repeated += 1
    return {
        "from_round": rows[0]["round"], "to_round": rows[-1]["round"],
        "last_group": rows[-1]["group"], "last_number": rows[-1]["number"],
        "group_frequency": {n: groups[n] for n in range(1, 6)},
        "position_frequency": [{d: pos[d] for d in "0123456789"} for pos in positions],
        "rounds_with_repeated_digits": repeated,
    }


def _prepare(raw: bytes) -> dict:
    records = json.loads(raw.decode("utf-8"), object_pairs_hook=pension.unique_keys)
    if not isinstance(records, dict) or not records:
        raise ValueError("기존 연금복권 공식 대결 기록을 확인하세요.")
    for key, record in records.items():
        if not key.isdecimal() or int(key) <= 0 or str(int(key)) != key:
            raise ValueError("기존 연금복권 회차 번호를 확인하세요.")
        pension.validate_picks(record, round_no=int(key))
    current, closes_at = pension.open_round(datetime.now(KST))
    existing = records.get(str(current))
    if current == pension.INITIAL_ROUND and existing and existing.keys() == {"GPT"}:
        return {
            "status": "ready", "round": current, "closes_at": closes_at.isoformat(),
            "existing_gpt": existing["GPT"], "summary": _summary(current, closes_at),
        }
    target = current + 1
    result = {"round": target, "opens_at": closes_at.isoformat()}
    if str(target) in records or target < FIRST_AUTO_ROUND:
        return {**result, "status": "skip"}
    if target <= max(map(int, records)):
        raise ValueError("이미 등록한 연금복권 회차보다 앞선 기록은 추가할 수 없습니다.")
    return {**result, "status": "ready", "summary": _summary(current, closes_at)}


def append(target: int, record: dict) -> dict:
    picks = pension.validate_picks(record)
    path = pension.PICKS_FILE
    temp = path.with_suffix(".json.new")
    stream = temp.open("xb")  # 다른 실행이 쓰고 있던 임시 파일은 건드리지 않는다.
    try:
        with stream:
            raw = path.read_bytes()
            plan = _prepare(raw)
            if plan["status"] != "ready" or plan["round"] != target:
                raise ValueError("현재 조회한 미완료 회차에만 공식 번호를 추가할 수 있습니다.")
            if "existing_gpt" in plan:
                if plan["existing_gpt"] != record["GPT"]:
                    raise ValueError("이미 공개한 GPT 번호와 설명은 변경할 수 없습니다.")
                records = json.loads(raw)
                records[str(target)]["Claude"] = picks["Claude"]
                content = json.dumps(records, ensure_ascii=False, indent=2) + "\n"
                deadline = plan["closes_at"]
            else:
                # 기존 회차의 서식과 선행 0까지 그대로 보존한다.
                new_record = json.dumps({str(target): picks}, ensure_ascii=False, indent=2)
                content = raw.decode("utf-8").rstrip()[:-1].rstrip() + "," + new_record[1:] + "\n"
                deadline = plan["opens_at"]
            if b"\r\n" in raw:
                content = content.replace("\r\n", "\n").replace("\n", "\r\n")
            stream.write(content.encode("utf-8"))
            stream.flush()
            os.fsync(stream.fileno())
        if path.read_bytes() != raw or datetime.now(KST) >= datetime.fromisoformat(deadline):
            raise ValueError("기록이 변경되었거나 공식 추천 공개 시각이 지났습니다.")
        os.replace(temp, path)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
    return {"status": "appended", "round": target}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--append", action="store_true")
    parser.add_argument("--round", type=int)
    args = parser.parse_args()
    if args.append != (args.round is not None):
        parser.error("--append와 --round N을 함께 지정하세요.")
    try:
        if args.append:
            record = json.loads(sys.stdin.buffer.read(), object_pairs_hook=pension.unique_keys)
            result = append(args.round, record)
        else:
            result = _prepare(pension.PICKS_FILE.read_bytes())
    except (OSError, ValueError) as exc:
        print(f"연금복권 공식 추천 중단: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
