"""임시 추첨 DB와 추천 파일로 공식 대결의 게시 경계를 확인한다."""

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

from lotto import ai_picks, weekly_picks as weekly
from lotto.db import SCHEMA
from lotto.picks import KST


class WeeklyPicksTest(unittest.TestCase):
    OPEN = datetime(2027, 1, 30, 20, tzinfo=KST)
    PICKS = {
        "Claude": {"numbers": [1, 3, 5, 8, 10, 12], "reason": "홀짝 세 개씩"},
        "GPT": {"numbers": [2, 13, 24, 37, 41, 45], "reason": '다섯 "번호대"'},
    }

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.file, self.db = root / "ai_picks.json", root / "draws.db"
        self.enterContext(patch.object(weekly, "PICKS_FILE", self.file))
        self.enterContext(patch.object(weekly, "DB_PATH", self.db))
        self.enterContext(patch.object(ai_picks, "PICKS_FILE", self.file))
        self.now = self.enterContext(patch.object(weekly, "datetime", wraps=datetime)).now
        self.now.return_value = self.OPEN - timedelta(days=3)
        self.original = json.dumps({"1261": self.PICKS}, ensure_ascii=False, indent=2).encode()
        self.file.write_bytes(self.original)
        with closing(sqlite3.connect(self.db)) as conn:
            conn.executescript(SCHEMA)
            for i in range(21):
                draw = (self.OPEN - timedelta(weeks=i + 1)).date().isoformat()
                conn.execute("INSERT INTO draws VALUES (?, ?, 1, 2, 3, 4, 5, 6, 7)", (1260 - i, draw))
            conn.commit()

    def cli(self, args=(), body=""):
        out, err = io.StringIO(), io.StringIO()
        with (
            patch.object(sys, "argv", ["weekly_picks", *args]),
            patch.object(sys, "stdin", io.TextIOWrapper(io.BytesIO(body.encode()))),
            redirect_stdout(out), redirect_stderr(err),
        ):
            code = weekly.main()
        if code:
            self.assertTrue(err.getvalue())
            self.assertEqual(out.getvalue(), "")
            return None
        return json.loads(out.getvalue())

    def test_preview_uses_last_20_main_numbers_only(self):
        plan = self.cli()
        self.assertEqual(plan["status"], "ready")
        self.assertEqual((plan["round"], plan["opens_at"]), (1262, self.OPEN.isoformat()))
        summary = plan["summary"]
        self.assertEqual((summary["from_round"], summary["to_round"]), (1241, 1260))
        self.assertEqual(summary["frequency"]["1"], 20)
        self.assertEqual(summary["frequency"]["7"], 0)
        self.assertEqual(summary["odd_count_distribution"]["3"], 20)
        self.assertEqual(summary["average_sum"], 21)
        self.assertEqual(self.file.read_bytes(), self.original)

    def test_append_only_once_and_keep_existing_bytes(self):
        args = ("--append", "--round", "1262")
        body = json.dumps(self.PICKS, ensure_ascii=False)
        self.assertEqual(self.cli(args, body), {"status": "appended", "round": 1262})
        saved = self.file.read_bytes()
        self.assertTrue(saved.startswith(self.original[:-2]))
        self.assertEqual(json.loads(saved), {"1261": self.PICKS, "1262": self.PICKS})
        self.assertEqual(len(ai_picks.recommendations(1262)), 2)
        self.assertEqual(self.cli()["status"], "skip")
        self.assertIsNone(self.cli(args, body))
        self.assertEqual(self.file.read_bytes(), saved)

    def test_reject_other_rounds_and_outdated_db(self):
        for target in (1260, 1261, 1263):
            with self.subTest(round=target), self.assertRaises(ValueError):
                weekly.append(target, self.PICKS)
        self.now.return_value = self.OPEN
        self.assertIsNone(self.cli())
        with self.assertRaises(ValueError):
            weekly.append(1262, self.PICKS)
        self.assertEqual(self.file.read_bytes(), self.original)

    def test_opening_during_append_prevents_publication(self):
        self.now.side_effect = [self.OPEN - timedelta(seconds=1), self.OPEN]
        with self.assertRaises(ValueError):
            weekly.append(1262, self.PICKS)
        self.assertEqual(self.file.read_bytes(), self.original)
        self.assertFalse(self.file.with_suffix(".json.new").exists())

    def test_failed_atomic_replace_leaves_no_partial_record(self):
        with patch.object(weekly.os, "replace", side_effect=OSError("busy")), self.assertRaises(OSError):
            weekly.append(1262, self.PICKS)
        self.assertEqual(self.file.read_bytes(), self.original)
        self.assertFalse(self.file.with_suffix(".json.new").exists())

    def test_reject_invalid_or_duplicate_picks(self):
        for change in [
            {"numbers": [1, 2, 3, 4, 5]}, {"numbers": [1, 2, 3, 4, 5, 5]},
            {"numbers": [1, 2, 3, 4, 5, 46]}, {"numbers": [False, 2, 3, 4, 5, 6]},
            {"numbers": self.PICKS["Claude"]["numbers"][::-1]}, {"reason": " "},
            {"reason": None}, {"reason": "두\n줄"}, {"extra": "정보"},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                weekly.append(1262, {**self.PICKS, "GPT": {**self.PICKS["GPT"], **change}})
        with self.assertRaises(ValueError):
            weekly.append(1262, {"GPT": self.PICKS["GPT"]})
        self.assertEqual(self.file.read_bytes(), self.original)

    def test_damaged_history_or_another_writer_stops_append(self):
        self.file.write_bytes(b'{"1261": {}, ' + self.original[1:])
        self.assertIsNone(self.cli())
        self.file.write_bytes(self.original)
        temp = self.file.with_suffix(".json.new")
        temp.write_bytes(b"other")
        with self.assertRaises(FileExistsError):
            weekly.append(1262, self.PICKS)
        self.assertEqual(temp.read_bytes(), b"other")
        self.assertEqual(self.file.read_bytes(), self.original)

    def test_incomplete_draws_or_missing_db(self):
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute("DELETE FROM draws WHERE round = 1258")
            conn.commit()
        self.assertIsNone(self.cli())
        self.db.unlink()
        self.assertIsNone(self.cli())
        self.assertFalse(self.db.exists())
