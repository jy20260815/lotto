"""다음 12회 예약 검사를 임시 추첨 DB와 추천 기록으로 검증한다."""

import io
import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing, redirect_stderr, redirect_stdout
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from lotto import pension, reserve, weekly_picks
from lotto.db import SCHEMA
from lotto.picks import KST


class ReserveTest(unittest.TestCase):
    NOW = datetime(2027, 1, 2, 18, tzinfo=KST)

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.lotto = root / "ai_picks.json"
        self.pension = root / "pension_ai.json"
        self.db = root / "lotto.db"
        self.enterContext(patch.object(weekly_picks, "PICKS_FILE", self.lotto))
        self.enterContext(patch.object(weekly_picks, "DB_PATH", self.db))
        self.enterContext(patch.object(pension, "PICKS_FILE", self.pension))
        self.now = self.enterContext(patch.object(reserve, "datetime", wraps=datetime)).now
        self.now.return_value = self.NOW
        self.enterContext(patch.object(weekly_picks, "datetime", wraps=datetime)).now.return_value = self.NOW
        self.draws = self.enterContext(patch.object(pension, "load_draws"))
        self.draws.return_value = [
            {
                "round": 349 - i, "draw_date": (datetime(2027, 1, 7) - timedelta(weeks=i)).date().isoformat(),
                "group": 4, "number": "012345", "bonus": "999999",
            }
            for i in range(20, 0, -1)
        ]
        with closing(sqlite3.connect(self.db)) as conn:
            conn.executescript(SCHEMA)
            for i in range(1, 21):
                day = (self.NOW - timedelta(weeks=i)).date().isoformat()
                conn.execute("INSERT INTO draws VALUES (?, ?, 1, 2, 3, 4, 5, 6, 7)", (1257 - i, day))
            conn.commit()
        self.lotto.write_bytes(json.dumps(self.entries(1257, 1261), indent=2).encode())
        self.pension.write_bytes(json.dumps(self.entries(349, 349), indent=2).encode())

    @staticmethod
    def entries(first, last):
        result = {}
        for n in range(first, last + 1):
            row = {}
            for i, model in enumerate(("GPT", "Claude")):
                if n >= 1257:
                    item = {"numbers": [1, 2, 3, 4, 5, 8 + (n - 1257) * 2 + i]}
                else:
                    item = {"group": i + 1, "number": f"{n * 2 + i:06d}"}
                row[model] = {**item, "reason": "임시 추천"}
            result[str(n)] = row
        return result

    def cli(self, product, mode=None, body=None, expected=0):
        out, err = io.StringIO(), io.StringIO()
        args = ["reserve", product] + ([mode] if mode else [])
        payload = json.dumps(body, ensure_ascii=False).encode() if not isinstance(body, bytes) else body
        with (
            patch.object(sys, "argv", args),
            patch.object(sys, "stdin", io.TextIOWrapper(io.BytesIO(payload))),
            redirect_stdout(out), redirect_stderr(err),
        ):
            status = reserve.main()
        self.assertEqual(status, expected, err.getvalue())
        if mode == "--needed" or status:
            self.assertEqual(out.getvalue(), "")
            return
        return json.loads(out.getvalue())

    def test_previews_exclude_current_and_already_reserved(self):
        lotto = self.cli("lotto")
        self.assertEqual((lotto["current"], lotto["targets"]), (1257, list(range(1262, 1270))))
        self.assertEqual(lotto["opens_at"], "2027-01-30T20:00:00+09:00")
        self.assertEqual(lotto["summary"]["to_round"], 1256)
        pt = self.cli("pension")
        self.assertEqual((pt["current"], pt["targets"]), (349, list(range(350, 362))))
        self.assertEqual(pt["opens_at"], "2027-01-07T17:00:00+09:00")
        self.assertEqual(pt["summary"]["last_number"], "012345")

    def test_check_never_writes_and_append_only_fills_missing(self):
        for product, path, body in [
            ("lotto", self.lotto, self.entries(1262, 1269)),
            ("pension", self.pension, self.entries(350, 361)),
        ]:
            with self.subTest(product=product):
                original = path.read_bytes()
                self.assertEqual(self.cli(product, "--check", body)["status"], "checked")
                self.assertEqual(original, path.read_bytes())
                self.assertEqual(self.cli(product, "--append", body)["status"], "appended")
                saved = path.read_bytes()
                self.assertTrue(saved.startswith(original[:-2]))
                self.assertEqual(json.loads(saved), {**json.loads(original), **body})
                self.assertEqual(self.cli(product)["status"], "skip")
                self.cli(product, "--needed", expected=1)
                self.cli(product, "--append", body, expected=2)
                self.assertEqual(path.read_bytes(), saved)

    def test_needed_is_independent_of_draw_data(self):
        self.db.unlink()
        self.draws.side_effect = AssertionError("추첨 파일 접근")
        self.cli("lotto", "--needed")
        self.cli("pension", "--needed")
        self.lotto.write_bytes(b'{"1257":{}, "1257":{}}')
        self.cli("lotto", "--needed", expected=2)
        self.pension.unlink()
        self.cli("pension", "--needed", expected=2)

    def test_exact_cutoff_changes_window_even_during_delay(self):
        for product, cutoff, expected in [
            ("lotto", self.NOW.replace(hour=20), 1258),
            ("pension", datetime(2027, 1, 7, 17, tzinfo=KST), 350),
        ]:
            self.now.return_value = cutoff
            plan = self.cli(product)
            self.assertEqual(plan["current"], expected)
            self.assertEqual(plan["targets"][-1], expected + 12)
            self.assertEqual(plan["status"], "wait")
            self.cli(product, "--append", {}, expected=2)
            self.cli(product, "--needed")

    def test_existing_future_entries_and_holes_are_preserved(self):
        original = self.entries(349, 361)
        missing = {"352": original.pop("352"), "360": original.pop("360")}
        self.pension.write_bytes(json.dumps(original).encode())
        self.assertEqual(self.cli("pension")["targets"], [352, 360])
        self.cli("pension", "--append", missing)
        self.assertEqual(json.loads(self.pension.read_bytes()), self.entries(349, 361))

    def test_long_offline_gap_only_reserves_unopened_rounds(self):
        self.now.return_value = self.NOW + timedelta(weeks=18)
        for product, current in [("lotto", 1275), ("pension", 367)]:
            with self.subTest(product=product):
                plan = self.cli(product)
                self.assertEqual(plan["status"], "wait")
                self.assertEqual(plan["current"], current)
                self.assertEqual(plan["targets"], list(range(current + 1, current + 13)))
        for row in self.draws.return_value:
            row["round"] += 18
            row["draw_date"] = (datetime.fromisoformat(row["draw_date"]) + timedelta(weeks=18)).date().isoformat()
        self.assertEqual(self.cli("pension")["status"], "ready")
        self.cli("pension", "--append", self.entries(367, 378), expected=2)
        self.cli("pension", "--append", self.entries(368, 379))
        self.assertEqual(json.loads(self.pension.read_bytes()), {**self.entries(349, 349), **self.entries(368, 379)})

    def test_rejects_partial_batches_malformed_tickets_and_duplicates(self):
        for product, path, first, last in [
            ("lotto", self.lotto, 1262, 1269), ("pension", self.pension, 350, 361),
        ]:
            before = path.read_bytes()
            body = self.entries(first, last)
            self.cli(product, "--check", self.entries(first, last - 1), expected=2)
            self.cli(product, "--check", self.entries(first - 1, last), expected=2)
            self.cli(product, "--append", self.entries(first, last + 1), expected=2)
            self.cli(product, "--append", b'{"1":{}, "1":{}}', expected=2)
            old = next(iter(json.loads(before).values()))["GPT"]
            if product == "lotto":
                old["numbers"].reverse()
            for change in [old, body[str(first)]["GPT"], {"reason": ""}, {"group": 6}]:
                candidate = self.entries(first, last)
                candidate[str(last)]["Claude"].update(change)
                self.cli(product, "--append", candidate, expected=2)
            self.assertEqual(before, path.read_bytes())

    def test_changed_results_across_validation_and_clock_boundary(self):
        body = self.entries(350, 361)
        before = self.pension.read_bytes()
        rows = self.draws.return_value
        changed = [*rows[:-1], {**rows[-1], "group": 5}]
        self.draws.side_effect = [rows, rows, changed, changed]
        self.cli("pension", "--append", body, expected=2)
        self.draws.side_effect = None
        self.now.side_effect = [self.NOW, self.NOW, datetime(2027, 1, 7, 17, tzinfo=KST)]
        self.cli("pension", "--append", body, expected=2)
        self.assertEqual(self.pension.read_bytes(), before)
        self.assertFalse(self.pension.with_suffix(".json.new").exists())

    def test_other_writer_and_replace_failure_leave_file_intact(self):
        body = self.entries(1262, 1269)
        before = self.lotto.read_bytes()
        temp = self.lotto.with_suffix(".json.new")
        with patch.object(reserve.os, "replace", side_effect=OSError("busy")):
            self.cli("lotto", "--append", body, expected=2)
        self.assertFalse(temp.exists())
        temp.write_bytes(b"other")
        self.cli("lotto", "--append", body, expected=2)
        self.assertEqual(temp.read_bytes(), b"other")
        self.assertEqual(self.lotto.read_bytes(), before)
