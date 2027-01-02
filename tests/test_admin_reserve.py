"""관리자 조회는 임시 추천 파일만 사용한다."""

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from lotto import admin_reserve, pension, reserve, weekly_picks
from lotto.picks import KST


class AdminReserveTest(unittest.TestCase):
    NOW = datetime(2027, 1, 2, 18, tzinfo=KST)

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.lotto = root / "lotto.json"
        self.pension = root / "pension.json"
        self.enterContext(patch.object(weekly_picks, "PICKS_FILE", self.lotto))
        self.enterContext(patch.object(pension, "PICKS_FILE", self.pension))
        self.enterContext(patch.object(reserve.sqlite3, "connect", side_effect=AssertionError("DB 접근")))
        self.enterContext(patch.object(pension, "load_draws", side_effect=AssertionError("추첨 자료 접근")))
        self.lotto.write_text(json.dumps({
            str(n): {
                "Claude": {"numbers": [1, 2, 3, 4, 5, n - 1250], "reason": f"{n} C"},
                "GPT": {"numbers": [11, 12, 13, 14, 15, n - 1230], "reason": f"{n} G"},
            } for n in (1257, 1258, 1269, 1270)
        }), encoding="utf-8")
        self.pension.write_text(json.dumps({
            str(n): {
                "Claude": {"group": 5, "number": f"{n:06d}", "reason": f"{n} C"},
                "GPT": {"group": 1, "number": f"{n:06d}", "reason": f"{n} G"},
            } for n in (349, 350, 361, 362)
        }), encoding="utf-8")

    def test_only_next_twelve_with_gaps_and_ordered_models(self):
        before = [path.read_bytes() for path in (self.lotto, self.pension)]
        data = admin_reserve.snapshot(self.NOW.astimezone(timezone.utc))
        self.assertEqual(data, json.loads(json.dumps(data)))
        self.assertEqual(data["as_of"], self.NOW.isoformat())
        self.assertEqual(set(data["products"]), {"lotto", "pension"})
        for product, current, cutoff, raw in [
            ("lotto", 1257, self.NOW.replace(hour=20), before[0]),
            ("pension", 349, datetime(2027, 1, 7, 17, tzinfo=KST), before[1]),
        ]:
            records = json.loads(raw)
            entry = data["products"][product]
            self.assertEqual(entry["current"], current)
            self.assertEqual(entry["closes_at"], cutoff.isoformat())
            self.assertEqual(len(entry["rounds"]), 12)
            for i, row in enumerate(entry["rounds"]):
                n = current + 1 + i
                self.assertEqual(row, {
                    "round": n,
                    "opens_at": (cutoff + timedelta(weeks=i)).isoformat(),
                    "closes_at": (cutoff + timedelta(weeks=i + 1)).isoformat(),
                    "picks": [] if i not in (0, 11) else [
                        {"model": model, **records[str(n)][model]} for model in ("GPT", "Claude")
                    ],
                })
        self.assertEqual(before, [path.read_bytes() for path in (self.lotto, self.pension)])

    def test_current_moves_at_exact_close_without_waiting_for_draw(self):
        for product, cutoff, current in [
            ("lotto", self.NOW.replace(hour=20), 1258),
            ("pension", datetime(2027, 1, 7, 17, tzinfo=KST), 350),
        ]:
            before = admin_reserve.snapshot(cutoff - timedelta(microseconds=1))["products"][product]
            after = admin_reserve.snapshot(cutoff)["products"][product]
            self.assertEqual((before["current"], after["current"]), (current - 1, current))
            self.assertEqual(after["rounds"][:-1], before["rounds"][1:])
            self.assertEqual(after["rounds"][-1]["round"], current + 12)
            self.assertEqual(len(after["rounds"][-1]["picks"]), 2)

    def test_one_clock_read_for_both_products(self):
        with patch.object(admin_reserve, "datetime", wraps=datetime) as clock:
            clock.now.return_value = self.NOW
            output = admin_reserve.snapshot()
            clock.now.assert_called_once_with(KST)
        self.assertEqual(output, admin_reserve.snapshot(self.NOW.replace(tzinfo=None)))

    def test_invalid_or_missing_record_file_raises(self):
        for path, number, field, value in [
            (self.lotto, "1258", "numbers", [1] * 6),
            (self.pension, "350", "number", "00123"),
        ]:
            original = path.read_bytes()
            record = json.loads(original)
            record[number]["GPT"][field] = value
            path.write_text(json.dumps(record), encoding="utf-8")
            with self.assertRaises(ValueError):
                admin_reserve.snapshot(self.NOW)
            path.unlink()
            with self.assertRaises(FileNotFoundError):
                admin_reserve.snapshot(self.NOW)
            path.write_bytes(original)
