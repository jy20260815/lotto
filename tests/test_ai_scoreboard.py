"""추천 성적은 추첨 결과가 있고 두 모델의 조합이 모두 유효한 회차만 집계한다."""

import json
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from lotto.web import app


def record(claude, gpt):
    return {
        "Claude": {"numbers": claude, "reason": "테스트 조합 A"},
        "GPT": {"numbers": gpt, "reason": "테스트 조합 B"},
    }


class AiScoreboardTest(unittest.TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(app))
        self.file = self.enterContext(patch("lotto.ai_picks.PICKS_FILE"))
        self.draws = self.enterContext(patch("lotto.ai_picks.all_draws"))
        self.draws.return_value = [
            {"round": n, "draw_date": day, "numbers": [1, 2, 3, 4, 5, 6], "bonus": 7}
            for n, day in enumerate(("2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"), 1253)
        ]

    def fetch(self):
        response = self.client.get("/api/ai-scoreboard")
        self.assertEqual(response.status_code, 200)
        self.file.read_text.assert_called_once()
        self.draws.assert_called_once()
        return response.json()

    def test_only_completed_rounds_and_valid_pairs(self):
        self.file.read_text.return_value = json.dumps({
            "1254": record([1, 2, 3, 8, 9, 10], [7, 8, 9, 10, 11, 12]),
            "1255": record([1, 2, 3, 4, 8, 9], [1, 2, 3, 4, 5, 8]),
            "1256": record([1, 2, 3, 4, 5, 7], [1, 2, 3, 4, 5, 6]),
            "1257": record([40, 41, 42, 43, 44, 45], [1, 2, 3, 4, 5, 6]),
        })
        data = self.fetch()
        self.assertEqual(data["rounds"], 3)
        self.assertEqual([row["round"] for row in data["history"]], [1256, 1255, 1254])
        latest = data["history"][0]
        self.assertEqual(latest["draw_date"], "2026-12-26")
        self.assertEqual([r["rank"] for r in latest["ai_results"]], [2, 1])
        self.assertTrue(latest["ai_results"][0]["bonus_matched"])
        self.assertEqual(data["models"], [
            {"model": "Claude", "matches": 12, "wins": 3, "best_rank": 2,
             "ranks": {"1": 0, "2": 1, "3": 0, "4": 1, "5": 1}},
            {"model": "GPT", "matches": 11, "wins": 2, "best_rank": 1,
             "ranks": {"1": 1, "2": 0, "3": 1, "4": 0, "5": 0}},
        ])

    def test_bad_pair_ignored_without_discarding_valid_round(self):
        self.file.read_text.return_value = json.dumps({
            "1254": {"Claude": {"numbers": [1, 2, 3, 4, 5, 6], "reason": "단독"}},
            "1255": record([1, 2, 3, 4, 5, 6], [1, 1, 2, 3, 4, 5]),
            "1256": record([1, 2, 8, 9, 10, 11], [1, 2, 3, 4, 5, 6]),
        })
        with self.assertLogs("lotto.ai_picks", level="WARNING"):
            data = self.fetch()
        self.assertEqual(data["rounds"], 1)
        self.assertEqual([row["round"] for row in data["history"]], [1256])
        self.assertIsNone(data["models"][0]["best_rank"])
        self.assertEqual(data["models"][1]["wins"], 1)

    def test_before_first_result_returns_empty_history_and_two_models(self):
        self.file.read_text.return_value = json.dumps({
            "1257": record([40, 41, 42, 43, 44, 45], [1, 2, 3, 4, 5, 6]),
        })
        data = self.fetch()
        self.assertEqual(data["rounds"], 0)
        self.assertEqual(data["history"], [])
        self.assertEqual([m["model"] for m in data["models"]], ["Claude", "GPT"])
        for model in data["models"]:
            self.assertEqual((model["wins"], model["best_rank"], model["matches"]), (0, None, 0))
            self.assertEqual(model["ranks"], dict.fromkeys("12345", 0))
