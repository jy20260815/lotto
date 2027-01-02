"""실행: py -m unittest discover tests  (data/lotto.db를 읽기 전용으로 사용)"""

import random
import re
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient

from lotto.check import rank_of
from lotto.generate import (
    VALID_RULES,
    Constraints,
    GenerationError,
    generate_combination,
    load_snapshot,
    snapshot_from_draws,
)
from lotto.web import app


class RankTest(unittest.TestCase):
    WIN = {1, 2, 3, 4, 5, 6}
    BONUS = 7

    def test_ranks(self):
        self.assertEqual(rank_of([1, 2, 3, 4, 5, 6], self.WIN, self.BONUS), 1)
        self.assertEqual(rank_of([1, 2, 3, 4, 5, 7], self.WIN, self.BONUS), 2)
        self.assertEqual(rank_of([1, 2, 3, 4, 5, 8], self.WIN, self.BONUS), 3)
        self.assertEqual(rank_of([1, 2, 3, 4, 7, 8], self.WIN, self.BONUS), 4)
        self.assertEqual(rank_of([1, 2, 3, 7, 8, 9], self.WIN, self.BONUS), 5)
        self.assertIsNone(rank_of([1, 2, 7, 8, 9, 10], self.WIN, self.BONUS))


class GenerateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = load_snapshot()

    def test_every_rule_returns_six_unique_numbers(self):
        rng = random.Random(0)
        for rule in VALID_RULES:
            numbers = generate_combination(rule, self.snapshot, rng=rng)["numbers"]
            self.assertEqual(len(set(numbers)), 6, rule)
            self.assertTrue(all(1 <= n <= 45 for n in numbers), rule)

    def test_constraints_are_respected(self):
        rng = random.Random(1)
        c = Constraints(include={7, 13}, exclude={1, 2, 3, 40}, odd_count=3, sum_min=100, sum_max=160)
        c.validate()
        for rule in VALID_RULES:
            for _ in range(5):
                numbers = generate_combination(rule, self.snapshot, c, rng)["numbers"]
                self.assertTrue({7, 13} <= set(numbers), rule)
                self.assertFalse({1, 2, 3, 40} & set(numbers), rule)
                self.assertEqual(sum(n % 2 for n in numbers), 3, rule)
                self.assertTrue(100 <= sum(numbers) <= 160, rule)

    def test_pool_limits_numbers_to_fixed_and_candidates(self):
        rng = random.Random(2)
        pool = {10, 12, 15, 17, 20, 22, 30, 31, 33, 37, 39}
        c = Constraints(include={9, 28, 44}, pool=pool | {9}, exclude={10}, sum_min=138, sum_max=157)
        c.validate()
        for rule in VALID_RULES:
            numbers = generate_combination(rule, self.snapshot, c, rng)["numbers"]
            self.assertTrue({9, 28, 44} <= set(numbers), rule)
            self.assertTrue(set(numbers) <= pool - {10} | {9, 28, 44}, rule)
            self.assertTrue(138 <= sum(numbers) <= 157, rule)
        with self.assertRaises(GenerationError):
            Constraints(include={1, 2, 3}, pool={4, 5}).validate()

    def test_invalid_constraints(self):
        with self.assertRaises(GenerationError):
            Constraints(include={5}, exclude={5}).validate()
        with self.assertRaises(GenerationError):
            Constraints(include={1, 3, 5}, odd_count=2).validate()
        with self.assertRaises(GenerationError):
            Constraints(include={1, 2, 3, 4, 5, 6}).validate()

    def test_snapshot_uses_only_given_draws(self):
        draws = [[1, 2, 3, 4, 5, 6]] * 3 + [[40, 41, 42, 43, 44, 45]]
        snap = snapshot_from_draws(draws, window=1)
        self.assertEqual({r["number"] for r in snap.alltime[:6]}, {1, 2, 3, 4, 5, 6})
        self.assertEqual({r["number"] for r in snap.recent[:6]}, {40, 41, 42, 43, 44, 45})
        self.assertEqual(snap.prev_draw, {40, 41, 42, 43, 44, 45})


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_index_and_static(self):
        page = self.client.get("/").text
        self.assertIn("AI 복권 연구소", page)
        ids = re.findall(r'\sid="([^"]+)"', page)
        self.assertEqual(len(ids), len(set(ids)), "화면에 같은 id가 중복됩니다")
        self.assertLess(page.index("/static/personal.js?v="), page.index("/static/app.js?v="))
        self.assertEqual(self.client.get("/static/personal.js").status_code, 200)
        self.assertEqual(self.client.get("/static/app.js").status_code, 200)

    def test_lottery_pages_are_isolated(self):
        for path, product, scripts in (
            ("/", "lotto", ["common", "personal", "app"]),
            ("/pension", "pension", ["common", "pension-rules", "pension-forecast", "pension-analysis", "pension"]),
        ):
            with self.subTest(path=path):
                page = self.client.get(path)
                self.assertEqual(page.status_code, 200)
                self.assertEqual(page.headers["Cache-Control"], "no-cache")
                html = page.text
                self.assertIn("<title>AI 복권 연구소</title>", html)
                self.assertIn(f'data-product="{product}"', html)
                self.assertIn(f'href="{path}" aria-current="page"', html)
                self.assertNotIn("@@", html)
                self.assertNotIn("?v=dev", html)
                ids = re.findall(r'\sid="([^"]+)"', html)
                self.assertEqual(len(ids), len(set(ids)))
                self.assertEqual(re.findall(r'src="/static/([\w-]+)\.js\?v=[a-f0-9]+"', html), scripts)
                self.assertEqual("/static/pension.css" in html, product == "pension")
                for asset in re.findall(r'(?:src|href)="(/static/[^"]+\?v=[a-f0-9]+)"', html):
                    self.assertEqual(self.client.get(asset).status_code, 200, asset)

    def test_pension_response_preserves_leading_zeros(self):
        response = self.client.get("/api/pension")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        result = response.json()
        self.assertEqual(set(result), {"round", "closes_at", "draws", "picks", "history", "unscored"})
        draw = next(d for d in result["draws"] if d["round"] == 333)
        self.assertEqual((draw["group"], draw["number"], draw["bonus"]), (4, "008973", "050305"))

    def test_pwa_files(self):
        manifest = self.client.get("/static/manifest.webmanifest").json()
        self.assertEqual(manifest["name"], "AI 복권 연구소")
        self.assertEqual((manifest["start_url"], manifest["display"]), ("/", "standalone"))
        for icon in manifest["icons"]:
            self.assertEqual(self.client.get(icon["src"]).status_code, 200, icon["src"])
        sw = self.client.get("/sw.js")
        self.assertEqual(sw.status_code, 200)
        self.assertIn("javascript", sw.headers["content-type"])
        page = self.client.get("/").text
        self.assertIn('rel="manifest"', page)
        self.assertNotIn("?v=dev", page)  # 화면 파일 주소에 버전 해시가 붙어야 한다

    def test_healthz_get_and_head(self):
        self.assertEqual(self.client.get("/healthz").json(), {"ok": True})
        self.assertEqual(self.client.head("/healthz").status_code, 200)

    def test_weekly_describes_frequency_and_group_selection(self):
        snapshot = snapshot_from_draws([[1, 2, 3, 4, 5, 6]] * 100)
        with patch("lotto.web.load_snapshot", return_value=snapshot):
            response = self.client.get("/api/weekly")
        self.assertEqual(response.status_code, 200)
        picks = {p["slot_rule"]: p for p in response.json()["picks"]}
        self.assertEqual(picks["all_high"]["label"], "고빈도만")
        self.assertEqual(picks["all_low"]["label"], "저빈도만")
        self.assertEqual(picks["biased"]["label"], "최근 100회 빈도 기준")
        for rule in ("all_high", "all_low", "fixed", "independent", "biased"):
            sources = [d["source"] for d in picks[rule]["detail"]]
            for source in sources:
                self.assertIn("빈도", source)
                self.assertNotRegex(source, r"[고저]확률|당첨")
            if rule == "independent":
                self.assertEqual(sum("그룹을 50% 확률로 선택" in s for s in sources), 2)

    def test_generate_with_constraints(self):
        res = self.client.get("/api/generate?rule=fixed&count=3&include=10&exclude=20,21&odd=3")
        self.assertEqual(res.status_code, 200)
        for combo in res.json()["combinations"]:
            self.assertIn(10, combo["numbers"])

    def test_generate_rejects_bad_constraints(self):
        self.assertEqual(self.client.get("/api/generate?include=5&exclude=5").status_code, 422)
        self.assertEqual(self.client.get("/api/generate?include=a").status_code, 400)

    def test_check_latest(self):
        latest = self.client.get("/api/draws/latest").json()
        res = self.client.post("/api/check", json={"tickets": [latest["numbers"]]})
        self.assertEqual(res.json()["results"][0]["rank"], 1)
        bad = self.client.post("/api/check", json={"tickets": [[1, 1, 2, 3, 4, 5]]})
        self.assertEqual(bad.status_code, 400)

    def test_history(self):
        latest = self.client.get("/api/draws/latest").json()
        res = self.client.post("/api/history", json={"tickets": [latest["numbers"]]}).json()
        result = res["results"][0]
        self.assertEqual(result["best_match"], 6)
        self.assertIn(latest["round"], result["best_rounds"])
        self.assertGreaterEqual(result["ranks"]["1"], 1)
        self.assertEqual(result["latest_overlap"], 6)

    def test_stats(self):
        data = self.client.get("/api/stats?window=100").json()
        self.assertEqual(data["total_draws"], 100)
        self.assertEqual(sum(n["count"] for n in data["numbers"]), 600)
        self.assertEqual(sum(o["count"] for o in data["odd_even"]), 100)
        self.assertEqual(sum(s["count"] for s in data["sums"]), 100)

    def test_simulate(self):
        data = self.client.get("/api/simulate?seed=1").json()
        self.assertEqual(len(data["draws"]), 10)
        amounts = [r["amount"] for r in data["results"]]
        self.assertEqual(amounts, [5, 10, 50, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000])
        for r in data["results"]:
            self.assertEqual(len(r["per_round"]), 10)
            for row in r["per_round"]:
                self.assertLessEqual(sum(row["ranks"].values()), r["amount"])
        big = data["results"][-1]
        # 천만 개 x 10회면 5등이 기댓값(약 224만 개) 근처에서 나와야 한다
        self.assertAlmostEqual(big["totals"]["5"], big["expected"]["5"], delta=big["expected"]["5"] * 0.01)

    def test_backtest(self):
        data = self.client.get("/api/backtest?rounds=10&tickets=2&seed=3").json()
        self.assertEqual(len(data["results"]), len(VALID_RULES) + 1)
        for r in data["results"]:
            self.assertEqual(r["tickets"], 20)

    def test_backtest_with_custom_conditions(self):
        res = self.client.get("/api/backtest?rounds=10&tickets=2&seed=3&include=9,28,44&pool=10,12,15,17,20,22")
        self.assertEqual(res.status_code, 200)
        custom = res.json()["results"][-1]
        self.assertEqual((custom["rule"], custom["tickets"]), ("custom", 20))
        self.assertEqual(self.client.get("/api/backtest?rounds=10&include=1,2,3&pool=4").status_code, 422)


if __name__ == "__main__":
    unittest.main()
