"""두 복권의 다음 12회 공식 추천 중 비어 있는 회차만 검증해 한 번에 등록한다."""

import argparse
import json
import os
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, time, timedelta

from . import pension, pension_weekly, weekly_picks
from .picks import KST

HORIZON = 12
WEEK = timedelta(weeks=1)
LOTTO_ANCHOR = datetime.combine(weekly_picks.FIRST_OPEN_DATE, time(20), KST)


def _calendar(product, now=None):
    now = now or datetime.now(KST)
    if product == "pension":
        return pension.open_round(now)
    weeks = (now - LOTTO_ANCHOR) // WEEK
    return weekly_picks.FIRST_ROUND + weeks, LOTTO_ANCHOR + (weeks + 1) * WEEK


def _records(raw, product, *, existing=False):
    records = json.loads(raw.decode("utf-8"), object_pairs_hook=pension.unique_keys)
    if not isinstance(records, dict) or not records:
        raise ValueError("회차별 공식 추천이 필요합니다.")
    valid = {}
    for key, record in records.items():
        if not key.isdecimal() or int(key) <= 0 or key != str(int(key)):
            raise ValueError("회차 번호를 확인하세요.")
        if product == "lotto":
            valid[int(key)] = weekly_picks._validate(record)
        else:
            valid[int(key)] = pension.validate_picks(record, round_no=int(key) if existing else None)
    return valid


def _summary(product, current, closes):
    # 결과 반영 지연과 형식 오류를 구분한다. 최신 자료 검증은 기존 주간 도구에 맡긴다.
    if product == "pension":
        if pension.load_draws()[-1]["round"] < current - 1:
            return None
        return pension_weekly._summary(current, closes)
    with closing(sqlite3.connect(weekly_picks.DB_PATH.as_uri() + "?mode=ro", uri=True)) as conn:
        latest = conn.execute("SELECT MAX(round) FROM draws").fetchone()[0]
    if latest is not None and latest < current - 1:
        return None
    upcoming, opens, summary = weekly_picks._upcoming()
    if upcoming != current + 1 or opens != closes:
        raise ValueError("판매 회차가 변경되었습니다.")
    return summary


def _targets(current, records):
    return [n for n in range(current + 1, current + HORIZON + 1) if n not in records]


def _plan(product, records):
    current, closes = _calendar(product)
    targets = _targets(current, records)
    opens = closes + WEEK * (targets[0] - current - 1) if targets else None
    summary = _summary(product, current, closes) if targets else None
    return {
        "status": "skip" if not targets else "ready" if summary else "wait",
        "current": current, "targets": targets, "opens_at": opens.isoformat() if opens else None,
        "summary": summary,
    }


def _ticket(item):
    if "numbers" in item:
        return tuple(item["numbers"])
    return item["group"], item["number"]


def _extend(product, raw, previous, targets, submitted):
    if sorted(submitted) != targets:
        raise ValueError("현재 비어 있는 미래 회차 전체만 제출하세요.")
    seen = {_ticket(item) for record in previous.values() for item in record.values()}
    for n in targets:
        for item in submitted[n].values():
            key = _ticket(item)
            if key in seen:
                raise ValueError(f"{n}회에 기존 추천 또는 다른 제출과 같은 조합이 있습니다.")
            seen.add(key)
    if product == "lotto":
        for n in targets:
            raw = weekly_picks._extend(raw, n, submitted[n])
        return raw
    tail = json.dumps({str(n): submitted[n] for n in targets}, indent=2, ensure_ascii=False)[1:] + "\n"
    if b"\r\n" in raw:
        tail = tail.replace("\n", "\r\n")
    return raw.rstrip()[:-1].rstrip() + b"," + tail.encode("utf-8")


def _verify(product, path, raw, previous, plan):
    if (_plan(product, previous) != plan or path.read_bytes() != raw
            or _calendar(product)[0] != plan["current"]):
        raise ValueError("판매 회차, 추첨 자료 또는 추천 기록이 변경되었습니다.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("product", choices=["lotto", "pension"])
    mode = parser.add_mutually_exclusive_group()
    for flag in ("--needed", "--check", "--append"):
        mode.add_argument(flag, action="store_true")
    args = parser.parse_args()
    product = args.product
    path = weekly_picks.PICKS_FILE if product == "lotto" else pension.PICKS_FILE
    try:
        raw = path.read_bytes()
        previous = _records(raw, product, existing=True)
        if args.needed:
            return 0 if _targets(_calendar(product)[0], previous) else 1
        plan = _plan(product, previous)
        if args.check or args.append:
            if plan["status"] != "ready":
                raise ValueError("등록 대상이 없거나 추첨 결과가 아직 반영되지 않았습니다.")
            submitted = _records(sys.stdin.buffer.read(), product)
            content = _extend(product, raw, previous, plan["targets"], submitted)
            if args.append:
                # 기존 주간 도구와 동일한 배타 파일을 사용한다.
                temp = path.with_suffix(".json.new")
                stream = temp.open("xb")
                try:
                    with stream:
                        stream.write(content)
                        stream.flush()
                        os.fsync(stream.fileno())
                    _verify(product, path, raw, previous, plan)
                    os.replace(temp, path)
                except BaseException:
                    temp.unlink(missing_ok=True)
                    raise
                plan["status"] = "appended"
            else:
                _verify(product, path, raw, previous, plan)
                plan["status"] = "checked"
        print(json.dumps(plan))
        return 0
    except (ValueError, OSError, sqlite3.Error) as exc:
        print(f"공식 추천 예약 중단: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
