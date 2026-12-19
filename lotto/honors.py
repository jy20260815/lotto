"""당첨 기록과 공개 동의. 사진은 운영자 검토 후 삭제한다."""
import base64
import io
import secrets
from collections import Counter, defaultdict

from PIL import Image

from .check import all_draws, get_draw, rank_of
from .picks import _run


def _tables(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS public_codes (
        client_id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS prize_reviews (
        client_id TEXT NOT NULL, round INTEGER NOT NULL, rank INTEGER NOT NULL,
        review_id TEXT UNIQUE NOT NULL, photo TEXT, status TEXT NOT NULL,
        PRIMARY KEY(client_id, round, rank))""")


def set_public(client, enabled):
    def work(conn, ph):
        _tables(conn)
        if enabled:
            conn.execute(f"INSERT INTO public_codes VALUES ({ph},{ph}) ON CONFLICT(client_id) DO NOTHING",
                         (client, secrets.token_hex(5).upper()))
            return conn.execute(f"SELECT code FROM public_codes WHERE client_id={ph}", (client,)).fetchone()[0]
        conn.execute(f"DELETE FROM public_codes WHERE client_id={ph}", (client,))
        conn.execute(f"DELETE FROM prize_reviews WHERE client_id={ph} AND status='pending'", (client,))
        return None
    return _run(work)


def records(client=None):
    """공개 목록에는 동의한 코드만, 개인 기록에는 본인 결과만 반환한다."""
    def work(conn, ph):
        _tables(conn)
        where = f" WHERE client_id={ph}" if client else ""
        args = (client,) if client else ()
        codes = dict(conn.execute("SELECT client_id, code FROM public_codes" + where, args).fetchall())
        reviews = {(c, r, k): s for c, r, k, s in conn.execute(
            "SELECT client_id, round, rank, status FROM prize_reviews" + where, args).fetchall()}
        rows = conn.execute("SELECT client_id, round, numbers FROM user_picks" + where +
                            " UNION SELECT client_id, round, numbers FROM cart_picks" + where,
                            args + args).fetchall()
        return codes, reviews, rows

    codes, reviews, rows = _run(work)
    draws = {d["round"]: (set(d["numbers"]), d["bonus"]) for d in all_draws()} if rows else {}
    counts = defaultdict(Counter)
    for owner, rnd, key in rows:
        if rnd in draws:
            rank = rank_of(list(map(int, key.split(","))), *draws[rnd])
            if rank:
                counts[rnd][owner, rank] += 1
    history = []
    for rnd, hits in sorted(counts.items(), reverse=True):
        ranks = Counter()
        entries = []
        for (owner, rank), count in sorted(hits.items(), key=lambda item: item[0][1]):
            ranks[rank] += count
            if client or owner in codes:
                status = reviews.get((owner, rnd, rank))
                entries.append(dict(code=codes.get(owner), rank=rank, count=count,
                                    status=status if client or status == "verified" else None))
        history.append(dict(round=rnd, ranks=dict(ranks), entries=entries))
    return dict(history=history, code=codes.get(client))


def submit(client, rnd, rank, photo):
    mine = records(client)
    if not mine["code"] or not any(h["round"] == rnd and rank in h["ranks"] for h in mine["history"]):
        raise ValueError("공개에 동의한 기기의 당첨 기록만 인증할 수 있습니다.")
    try:
        with Image.open(io.BytesIO(base64.b64decode(photo, validate=True)), formats=["JPEG"]) as img:
            if max(img.size) > 1600:
                raise ValueError
            output = io.BytesIO()
            img.convert("RGB").save(output, "JPEG", quality=88)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ValueError("인증 사진을 읽을 수 없습니다.") from exc
    def work(conn, ph):
        # 동의 철회와 제출이 겹칠 때 같은 행을 잠근다.
        if not conn.execute(f"UPDATE public_codes SET code=code WHERE client_id={ph}", (client,)).rowcount:
            return False
        return bool(conn.execute(f"""INSERT INTO prize_reviews VALUES ({ph},{ph},{ph},{ph},{ph},'pending')
            ON CONFLICT(client_id,round,rank) DO UPDATE SET photo=excluded.photo,
            review_id=excluded.review_id,status='pending' WHERE prize_reviews.status='rejected'""",
            (client, rnd, rank, secrets.token_hex(8), base64.b64encode(output.getvalue()).decode())).rowcount)
    return _run(work)


def review(review_id, approve):
    def work(conn, ph):
        _tables(conn)
        return conn.execute(f"UPDATE prize_reviews SET photo=NULL,status={ph} WHERE review_id={ph} AND status='pending'",
                            ("verified" if approve else "rejected", review_id)).rowcount
    return _run(work)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="운영자 전용 구매 인증 검토")
    parser.add_argument("action", choices=["list", "show", "approve", "reject"])
    parser.add_argument("id", nargs="?")
    args = parser.parse_args()
    if args.action in ("approve", "reject"):
        print(review(args.id, args.action == "approve"))
    else:
        def pending(conn, ph):
            _tables(conn)
            if args.action == "list":
                return conn.execute("SELECT review_id, round, rank, code FROM prize_reviews JOIN public_codes USING(client_id) WHERE status='pending'").fetchall()
            return conn.execute(f"SELECT photo,client_id,round,rank FROM prize_reviews WHERE review_id={ph} AND status='pending'", (args.id,)).fetchall()
        for row in _run(pending):
            if args.action == "list":
                print(*row)
            else:
                photo, owner, rnd, rank = row
                draw = get_draw(rnd)
                def candidates(conn, ph):
                    return conn.execute(
                        f"SELECT numbers FROM user_picks WHERE client_id={ph} AND round={ph} "
                        f"UNION SELECT numbers FROM cart_picks WHERE client_id={ph} AND round={ph}",
                        (owner, rnd, owner, rnd)).fetchall()
                for (key,) in _run(candidates):
                    if draw and rank_of(list(map(int, key.split(","))), set(draw["numbers"]), draw["bonus"]) == rank:
                        print(f"{rnd}회 {rank}등 · {key}")
                Image.open(io.BytesIO(base64.b64decode(photo))).show()
