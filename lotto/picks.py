"""이용자들이 고른 '오늘의 번호'를 회차별로 모아 두고, 발표 뒤 이용자 당첨을 센다.

Render 무료 디스크는 재배포(매주 당첨 번호 갱신)마다 지워지므로 운영에서는 DATABASE_URL(Neon Postgres)에
저장한다. 환경변수가 없으면 로컬 개발·테스트용 SQLite 파일을 쓴다. 두 DB에 같은 SQL을 쓰고 자리표시자만 바꾼다.
"""

import os
import sqlite3
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

from .check import get_draw, rank_of

KST = timezone(timedelta(hours=9))
SALES_CLOSE = time(20, 0)  # 토요일 20:00 판매 마감, 20:35 추첨
SATURDAY = 5
LOCAL_DB = Path(__file__).resolve().parent.parent / "data" / "user_picks.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS {table} (
    client_id TEXT NOT NULL,
    round INTEGER NOT NULL,
    numbers TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (client_id, round, numbers)
)
"""


class StoreError(RuntimeError):
    """집계 저장소에 연결하거나 쓰지 못했을 때."""


def open_round(latest: dict, now: datetime | None = None) -> tuple[int, datetime]:
    """지금 사면 들어가는 회차와 그 판매 마감 시각(KST).
    latest는 DB의 최신 회차 {round, draw_date}. 결과가 아직 반영되지 않은 공백 시간도 날짜 차이로 맞춘다."""
    now = (now or datetime.now(KST)).astimezone(KST)
    close = datetime.combine(now.date() + timedelta(days=(SATURDAY - now.weekday()) % 7), SALES_CLOSE, KST)
    if close <= now:
        close += timedelta(days=7)
    weeks = (close.date() - date.fromisoformat(latest["draw_date"])).days // 7
    return latest["round"] + weeks, close


def _connect():
    url = os.environ.get("DATABASE_URL")
    if url:
        import psycopg  # 운영(Neon)에서만 필요

        return psycopg.connect(url, connect_timeout=10), "%s"
    LOCAL_DB.parent.mkdir(parents=True, exist_ok=True)
    return sqlite3.connect(LOCAL_DB), "?"


def _run(work):
    """연결 → 표 준비 → work(conn, 자리표시자) → 커밋. 저장소 오류는 StoreError로 바꾼다."""
    try:
        conn, ph = _connect()
    except Exception as exc:
        raise StoreError("이용자 번호 저장소에 연결하지 못했습니다") from exc
    try:
        for table in ("user_picks", "cart_picks"):
            conn.execute(SCHEMA.format(table=table))
        result = work(conn, ph)
        conn.commit()
        return result
    except Exception as exc:
        raise StoreError("이용자 번호 저장소를 처리하지 못했습니다") from exc
    finally:
        conn.close()


def _key(numbers: list[int]) -> str:
    return ",".join(str(n) for n in sorted(numbers))


def replace_picks(client_id: str, round_no: int, combos: list[list[int]], *, cart: bool = False) -> int:
    """오늘의 번호와 집계에 참여한 장바구니는 따로 갱신한다."""
    table = "cart_picks" if cart else "user_picks"
    keys = sorted({_key(c) for c in combos})
    stamp = datetime.now(KST).isoformat(timespec="seconds")

    def work(conn, ph):
        conn.execute(f"DELETE FROM {table} WHERE client_id = {ph} AND round = {ph}", (client_id, round_no))
        for key in keys:
            conn.execute(
                f"INSERT INTO {table} (client_id, round, numbers, created_at) VALUES ({ph}, {ph}, {ph}, {ph})",
                (client_id, round_no, key, stamp),
            )
        return len(keys)

    return _run(work)


def device_picks(client_id: str, round_no: int) -> list[list[int]]:
    """이 기기가 그 회차에 남긴 오늘의 번호. 회차가 넘어가면 화면에서는 비워지므로 당첨 확인은 여기서 꺼낸다."""
    rows = _run(lambda conn, ph: conn.execute(
        f"SELECT numbers FROM user_picks WHERE client_id = {ph} AND round = {ph} ORDER BY numbers",
        (client_id, round_no)).fetchall())
    return [[int(n) for n in numbers.split(",")] for (numbers,) in rows]


def round_summary(round_no: int) -> dict:
    """그 회차에 모인 조합 수·참여 기기 수. 발표된 회차면 등수별 당첨 조합 수까지. 번호·기기 정보는 내보내지 않는다."""
    rows = _run(lambda conn, ph: conn.execute(
        f"SELECT client_id, numbers FROM user_picks WHERE round = {ph} "
        f"UNION SELECT client_id, numbers FROM cart_picks WHERE round = {ph}",
        (round_no, round_no)).fetchall())
    summary = {
        "round": round_no,
        "combos": len(rows),
        "participants": len({client_id for client_id, _ in rows}),
        "announced": False,
    }
    draw = get_draw(round_no)
    if draw:
        winning = set(draw["numbers"])
        ranks = Counter(rank_of([int(n) for n in numbers.split(",")], winning, draw["bonus"]) for _, numbers in rows)
        summary["announced"] = True
        summary["ranks"] = {r: ranks.get(r, 0) for r in range(1, 6)}
    return summary
