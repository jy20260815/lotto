"""이용자 오늘의 번호 집계. 실행: py -m unittest discover tests
임시 SQLite 파일을 쓰므로 실제 집계 저장소(DATABASE_URL)나 data/user_picks.db는 건드리지 않는다."""

import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient

from lotto import picks
from lotto.check import get_draw
from lotto.picks import KST, open_round, replace_picks, round_summary
from lotto.web import app


class OpenRoundTest(unittest.TestCase):
    LATEST = {"round": 1253, "draw_date": "2026-12-05"}  # 토요일

    def at(self, text):
        return open_round(self.LATEST, datetime.fromisoformat(text).replace(tzinfo=KST))

    def test_sales_close_boundary(self):
        self.assertEqual(self.at("2026-12-12T19:59")[0], 1254)  # 마감 전 → 이번 토요일 회차
        self.assertEqual(self.at("2026-12-12T20:01")[0], 1255)  # 마감 후, 결과 반영 전 → 다음 회차
        self.assertEqual(self.at("2026-12-06T10:00")[0], 1254)  # 일요일
        close = self.at("2026-12-12T19:59")[1]
        self.assertEqual((close.date().isoformat(), close.hour), ("2026-12-12", 20))

    def test_after_result_arrives(self):
        latest = {"round": 1254, "draw_date": "2026-12-12"}
        now = datetime.fromisoformat("2026-12-12T23:40").replace(tzinfo=KST)
        self.assertEqual(open_round(latest, now)[0], 1255)


class PicksStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.patches = [
            mock.patch.object(picks, "LOCAL_DB", Path(self.tmp.name) / "picks.db"),
            mock.patch.dict(os.environ, {"DATABASE_URL": ""}),
        ]
        for p in self.patches:
            p.start()
        self.client = TestClient(app)

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    def test_summary_counts_ranks_for_announced_round(self):
        draw = get_draw()
        win, bonus = draw["numbers"], draw["bonus"]
        others = [n for n in range(1, 46) if n not in win and n != bonus]
        first = sorted(win)
        fourth = sorted(win[:4] + others[:2])
        replace_picks("device-aaaa", draw["round"], [first, fourth])
        replace_picks("device-bbbb", draw["round"], [fourth, others[:6]])
        summary = self.client.get(f"/api/picks/results?round={draw['round']}").json()
        self.assertTrue(summary["announced"])
        self.assertEqual((summary["combos"], summary["participants"]), (4, 2))
        self.assertEqual(summary["ranks"], {"1": 1, "2": 0, "3": 0, "4": 2, "5": 0})

    def test_cart_banner_counts_each_device_combo_once(self):
        draw = get_draw()
        first = draw["numbers"]
        second = first[:5] + [draw["bonus"]]
        body = {"client_id": "device-cart", "source": "cart", "numbers": [first[::-1], second]}
        with mock.patch("lotto.web._open_round", return_value=(draw["round"], "")):
            self.assertEqual(self.client.put("/api/picks", json=body).json()["count"], 2)
            self.assertEqual(round_summary(draw["round"])["ranks"][2], 1)
            replace_picks("device-cart", draw["round"], [first])
            summary = round_summary(draw["round"])
            self.assertEqual((summary["participants"], summary["combos"]), (1, 2))
            self.assertEqual(summary["ranks"], {1: 1, 2: 1, 3: 0, 4: 0, 5: 0})
            self.assertEqual(picks.device_picks("device-cart", draw["round"]), [sorted(first)])
            self.client.put("/api/picks", json={**body, "numbers": []})
            self.assertEqual(round_summary(draw["round"])["combos"], 1)

    def test_honors_consent_and_private_review(self):
        import base64
        import io
        from PIL import Image
        from lotto import honors
        draw = get_draw()
        rnd = draw["round"]
        device = {"client_id": "test-secret-device"}
        replace_picks(device["client_id"], rnd, [draw["numbers"]])
        public = lambda: self.client.get("/api/honors").json()["history"][0]
        self.assertEqual(public()["entries"], [])
        self.assertEqual(public()["ranks"], {"1": 1})
        self.assertFalse(self.client.post("/api/honors/mine", json={"client_id":"other-device"}).json()["history"])
        change = lambda enabled: self.client.put("/api/honors/visibility", json={**device, "enabled":enabled}).json()["code"]
        code = change(True)
        self.assertEqual(public()["entries"][0]["code"], code)
        self.assertNotIn(device["client_id"], str(public()))
        buf = io.BytesIO()
        Image.new("RGB", (25, 25)).save(buf, "JPEG")
        body = {**device, "round":rnd, "rank":1, "photo":base64.b64encode(buf.getvalue()).decode()}
        post = lambda **changes: self.client.post("/api/honors/proof", json={**body, **changes})
        self.assertEqual(post(rank=2).status_code, 400)
        self.assertEqual(post(photo="bad").status_code, 400)
        self.assertEqual(post().status_code, 200)
        self.assertEqual(post().status_code, 409)
        self.assertIsNone(public()["entries"][0]["status"])
        pending = lambda: picks._run(lambda conn, ph: conn.execute("SELECT review_id FROM prize_reviews WHERE photo IS NOT NULL").fetchall())
        change(False)
        self.assertEqual(pending(), [])
        self.assertEqual(post().status_code, 400)
        change(True)
        self.assertEqual(post().status_code, 200)
        self.assertEqual(honors.review(pending()[0][0], True), 1)
        self.assertEqual(pending(), [])
        self.assertEqual(public()["entries"][0]["status"], "verified")
        self.assertEqual(post().status_code, 409)
        change(False)
        self.assertEqual(public()["entries"], [])

    def test_put_replaces_this_device_only(self):
        body = {"client_id": "device-cccc", "numbers": [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]]}
        res = self.client.put("/api/picks", json=body).json()
        round_no = res["round"]
        self.assertEqual(res["count"], 2)
        self.client.put("/api/picks", json={"client_id": "device-dddd", "numbers": [[1, 2, 3, 4, 5, 6]]})
        self.client.put("/api/picks", json={"client_id": "device-cccc", "numbers": []})  # 모두 해제
        summary = round_summary(round_no)
        self.assertFalse(summary["announced"])  # 열린 회차는 아직 발표 전
        self.assertEqual((summary["combos"], summary["participants"]), (1, 1))
        self.assertNotIn("ranks", summary)

    def test_mine_returns_only_this_device_round(self):
        replace_picks("device-gggg", 1000, [[7, 8, 9, 10, 11, 12], [1, 2, 3, 4, 5, 6]])
        replace_picks("device-gggg", 1001, [[20, 21, 22, 23, 24, 25]])
        replace_picks("device-hhhh", 1000, [[30, 31, 32, 33, 34, 35]])
        mine = self.client.post("/api/picks/mine", json={"client_id": "device-gggg", "round": 1000}).json()
        self.assertEqual(mine["numbers"], [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]])
        none = self.client.post("/api/picks/mine", json={"client_id": "device-iiii", "round": 1000}).json()
        self.assertEqual(none["numbers"], [])
        self.assertEqual(self.client.post("/api/picks/mine", json={"client_id": "x", "round": 1000}).status_code, 400)

    @mock.patch("lotto.web.get_draw", return_value=OpenRoundTest.LATEST)
    def test_put_round_boundary_protects_new_selection(self, _draw):
        old = [[1, 2, 3, 4, 5, 6]]
        new = [[7, 8, 9, 10, 11, 12], [13, 14, 15, 16, 17, 18]]
        before = datetime(2026, 12, 12, 19, 59, 59, tzinfo=KST)
        closed = datetime(2026, 12, 12, 20, 0, tzinfo=KST)
        for source in ("today", "cart"):
            body = {"client_id": "device-cutoff-" + source, "source": source}
            with self.subTest(source=source), mock.patch("lotto.web.open_round") as clock:
                clock.side_effect = lambda latest: open_round(latest, before)
                early = self.client.put("/api/picks", json={**body, "round": 1254, "numbers": old})
                self.assertEqual(early.json(), {"round": 1254, "count": 1})
                clock.side_effect = lambda latest: open_round(latest, closed)
                current = self.client.put("/api/picks", json={**body, "round": 1255, "numbers": new})
                self.assertEqual(current.json(), {"round": 1255, "count": 2})
                with mock.patch("lotto.web.replace_picks", return_value=1) as save:
                    for rnd, numbers in [(1254, old), (1254, []), (1256, old)]:
                        res = self.client.put("/api/picks", json={**body, "round": rnd, "numbers": numbers})
                        self.assertEqual(res.status_code, 409)
                        self.assertIn("1255회", res.json()["detail"])
                    save.assert_not_called()
        with mock.patch.object(picks, "get_draw", return_value=None):
            self.assertEqual(round_summary(1254)["combos"], 2)
            self.assertEqual(round_summary(1255)["combos"], 4)

    @mock.patch("lotto.web._open_round", return_value=(1255, ""))
    def test_put_optional_round_must_be_positive(self, _current):
        body = {"client_id": "device-legacy", "numbers": [[1, 2, 3, 4, 5, 6]]}
        for source in ("today", "cart"):
            response = self.client.put("/api/picks", json={**body, "source": source})
            self.assertEqual(response.json(), {"round": 1255, "count": 1})
        for invalid in (0, -1, 1.5, True):
            with self.subTest(invalid=invalid):
                res = self.client.put("/api/picks", json={**body, "round": invalid})
                self.assertEqual(res.status_code, 422)

    def test_put_rejects_bad_input(self):
        good = [1, 2, 3, 4, 5, 6]
        self.assertEqual(self.client.put("/api/picks", json={"client_id": "x", "numbers": [good]}).status_code, 400)
        self.assertEqual(self.client.put("/api/picks", json={"client_id": "device-eeee", "numbers": [[1, 1, 2, 3, 4, 5]]}).status_code, 400)
        many = [[a, a + 1, a + 2, a + 3, a + 4, 45] for a in range(1, 40)] + [[1, 2, 3, 4, 5, 7 + i] for i in range(12)]
        self.assertEqual(self.client.put("/api/picks", json={"client_id": "device-eeee", "numbers": many}).status_code, 400)

    def test_store_failure_is_503(self):
        with mock.patch.dict(os.environ, {"DATABASE_URL": "postgresql://nobody@127.0.0.1:1/none"}):
            res = self.client.put("/api/picks", json={"client_id": "device-ffff", "numbers": [[1, 2, 3, 4, 5, 6]]})
        self.assertEqual(res.status_code, 503)

    def test_round_endpoint(self):
        data = self.client.get("/api/picks/round").json()
        self.assertGreater(data["round"], get_draw()["round"])
        self.assertIn("T20:00:00+09:00", data["closes_at"])


if __name__ == "__main__":
    unittest.main()
