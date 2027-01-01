"""회차별 AI 추천과 당첨 대조를 고정된 시각과 가상 추첨 결과로 검증한다."""

import json
import unittest
from datetime import datetime, timedelta
from functools import partial
from unittest.mock import patch

from fastapi.testclient import TestClient

from lotto.picks import KST, open_round
from lotto.web import app


class AiPicksTest(unittest.TestCase):
    CLOSE = datetime(2027, 1, 2, 20, tzinfo=KST)
    PICKS = {"GPT": [5, 14, 18, 27, 32, 43], "Claude": [6, 13, 22, 29, 37, 44]}

    def setUp(self):
        self.client = self.enterContext(TestClient(app))
        self.get_draw = self.enterContext(patch("lotto.web.get_draw"))
        # 추첨 결과가 늦게 반영돼도 판매 마감 시각을 기준으로 회차가 바뀐다.
        self.get_draw.return_value = {
            "round": 1255, "draw_date": "2026-12-19", "numbers": [1, 2, 3, 4, 5, 6], "bonus": 7,
        }

    def at(self, now):
        with patch("lotto.web.open_round", partial(open_round, now=now)):
            response = self.client.get("/api/picks/round")
        self.assertEqual(response.status_code, 200)
        return response.json()

    def test_sales_close_switches_recommendations(self):
        before = self.at(self.CLOSE - timedelta(seconds=1))
        self.assertEqual(before["round"], 1257)
        self.assertEqual(before["closes_at"], self.CLOSE.isoformat())
        self.assertEqual({p["model"]: p["numbers"] for p in before["ai_picks"]}, self.PICKS)
        after = self.at(self.CLOSE)
        self.assertEqual(after["round"], 1258)
        self.assertEqual(after["closes_at"], (self.CLOSE + timedelta(weeks=1)).isoformat())
        self.assertNotEqual({p["model"]: p["numbers"] for p in after["ai_picks"]}, self.PICKS)
        self.assertCountEqual(after["ai_picks"], self.at(self.CLOSE + timedelta(days=1))["ai_picks"])

    def test_published_rounds(self):
        for round_no in range(1257, 1262):
            with self.subTest(round=round_no):
                now = self.CLOSE + timedelta(weeks=round_no - 1257, days=-1)
                data = self.at(now)
                self.assertEqual(data["round"], round_no)
                picks = data["ai_picks"]
                self.assertCountEqual([p["model"] for p in picks], ["GPT", "Claude"])
                for pick in picks:
                    numbers = pick["numbers"]
                    self.assertEqual(len(numbers), 6)
                    self.assertEqual(len(set(numbers)), 6)
                    self.assertTrue(all(type(n) is int and 1 <= n <= 45 for n in numbers))
                    self.assertTrue(pick["reason"].strip())

    def test_unpublished_round_has_no_fallback(self):
        self.assertEqual(self.at(self.CLOSE - timedelta(days=8))["ai_picks"], [])
        for path in ("/api/draws/latest", "/api/draws/1255"):
            self.assertEqual(self.client.get(path).json()["ai_results"], [])

    def test_invalid_record_does_not_break_existing_features(self):
        for invalid in ([1, 2, 2, 3, 4, 5], [1, 2, 3, 4, 5, 46], [True, 2, 3, 4, 5, 6]):
            record = {
                "Claude": {"numbers": self.PICKS["Claude"], "reason": "정상"},
                "GPT": {"numbers": invalid, "reason": "오류"},
            }
            with self.subTest(invalid=invalid), patch("lotto.ai_picks.PICKS_FILE") as file:
                file.read_text.return_value = json.dumps({"1255": record, "1257": record})
                with self.assertLogs("lotto.ai_picks", level="WARNING"):
                    current = self.at(self.CLOSE - timedelta(seconds=1))
                    draw = self.client.get("/api/draws/latest").json()
                self.assertEqual(current["round"], 1257)
                self.assertEqual(current["ai_picks"], [])
                self.assertEqual(draw["numbers"], self.get_draw.return_value["numbers"])
                self.assertEqual(draw["ai_results"], [])

    def test_draw_checks_only_its_own_recommendations(self):
        draw = {"round": 1257, "draw_date": "2027-01-02", "numbers": [5, 14, 18, 27, 32, 45], "bonus": 43}
        previous = dict(draw, round=1256, draw_date="2026-12-26")
        self.get_draw.side_effect = lambda n=None: previous.copy() if n == 1256 else draw.copy()
        for path in ("/api/draws/latest", "/api/draws/1257"):
            with self.subTest(path=path):
                results = self.client.get(path).json()["ai_results"]
                self.assertEqual(len(results), 2)
                self.assertEqual({r["model"]: r["numbers"] for r in results}, self.PICKS)
                by_model = {r["model"]: r for r in results}
                gpt, claude = by_model["GPT"], by_model["Claude"]
                self.assertEqual(gpt["matched"], [5, 14, 18, 27, 32])
                self.assertTrue(gpt["bonus_matched"])
                self.assertEqual((gpt["rank"], gpt["rank_label"]), (2, "2등"))
                self.assertEqual(claude["matched"], [])
                self.assertFalse(claude["bonus_matched"])
                self.assertEqual((claude["rank"], claude["rank_label"]), (None, "낙첨"))
        self.assertEqual(self.client.get("/api/draws/1256").json()["ai_results"], [])
