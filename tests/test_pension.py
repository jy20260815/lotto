"""연금복권 공식 대결 기록과 게시 시각을 임시 파일로 검증한다."""

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from lotto import pension, pension_weekly as weekly
from lotto.picks import KST


class PensionTest(unittest.TestCase):
    CLOSE = datetime(2027, 1, 7, 17, tzinfo=KST)
    BEFORE = CLOSE - timedelta(seconds=1)
    DRAW = CLOSE.replace(hour=19, minute=5)
    PICKS = {
        "Claude": {"group": 1, "number": "001100", "reason": "앞뒤 두 자리가 같습니다."},
        "GPT": {"group": 5, "number": "987654", "reason": "여섯 자리를 내림차순으로 골랐습니다."},
    }

    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = folder / "pension_ai.json"
        self.enterContext(patch.object(pension, "PICKS_FILE", self.path))
        self.original = json.dumps({"349": self.PICKS}, indent=2, ensure_ascii=False).encode()
        self.path.write_bytes(self.original)
        self.draws = self.enterContext(patch.object(pension, "load_draws"))
        self.draws.return_value = [
            {
                "round": 349 - i, "draw_date": (self.CLOSE - timedelta(weeks=i)).date().isoformat(),
                "group": 2, "number": "011232", "bonus": "912345",
            }
            for i in range(21, 0, -1)
        ]
        self.now = self.enterContext(patch.object(weekly, "datetime", wraps=datetime)).now
        self.now.return_value = self.BEFORE

    def cli(self, args=(), body=""):
        out, err = io.StringIO(), io.StringIO()
        with (
            patch.object(sys, "argv", ["pension_weekly", *args]),
            patch.object(sys, "stdin", io.TextIOWrapper(io.BytesIO(body.encode()))),
            redirect_stdout(out), redirect_stderr(err),
        ):
            result = weekly.main()
        if result:
            self.assertTrue(err.getvalue())
            self.assertFalse(out.getvalue())
            return None
        return json.loads(out.getvalue())

    def test_thursday_sales_cutoff_and_result_publication_are_separate(self):
        self.path.write_text(json.dumps({str(n): self.PICKS for n in (348, 349, 350, 351)}))
        self.draws.return_value.append(dict(self.draws.return_value[-1], round=349, draw_date="2027-01-07"))
        before = pension.snapshot(self.BEFORE.astimezone(timezone.utc))
        self.assertEqual(before["round"], 349)
        self.assertEqual(before["closes_at"], self.CLOSE.isoformat())
        self.assertEqual(before["picks"][0], {"model": "Claude", **self.PICKS["Claude"]})
        self.assertEqual(before["draws"][-1]["round"], 348)
        self.assertEqual([r["round"] for r in before["history"]], [348])
        self.assertEqual(before["unscored"], [])
        for time in (self.CLOSE, self.DRAW - timedelta(seconds=1)):
            after = pension.snapshot(time)
            self.assertEqual(after["round"], 350)
            self.assertEqual(after["closes_at"], (self.CLOSE + pension.WEEK).isoformat())
            self.assertEqual(after["history"], before["history"])
            self.assertEqual(after["unscored"], [{"round": 349, "picks": before["picks"]}])
            self.assertEqual(after["draws"], before["draws"])
        published = pension.snapshot(self.DRAW)
        self.assertEqual(published["draws"][-1]["round"], 349)
        self.assertEqual([r["round"] for r in published["history"]], [349, 348])
        self.assertEqual(published["unscored"], [])

    def test_missing_results_and_future_recommendations(self):
        self.path.write_text(json.dumps({"349": self.PICKS, "351": self.PICKS}))
        snapshot = pension.snapshot(self.DRAW + timedelta(days=2))
        self.assertEqual(snapshot["round"], 350)
        self.assertEqual(snapshot["history"], [])
        self.assertEqual(snapshot["picks"], [])
        self.assertEqual(snapshot["draws"][-1]["round"], 348)
        self.draws.side_effect = ValueError("깨진 추첨 자료")
        with self.assertLogs("lotto.pension", level="WARNING"):
            snapshot = pension.snapshot(self.BEFORE)
        self.assertEqual(snapshot["draws"], [])
        self.assertEqual(len(snapshot["picks"]), 2)

    def test_bad_pick_omits_the_pair_but_preserves_valid_rounds(self):
        self.path.write_text(json.dumps({"348": self.PICKS, "349": {"Claude": self.PICKS["Claude"]}}))
        with self.assertLogs("lotto.pension", level="WARNING"):
            result = pension.snapshot(self.BEFORE)
        self.assertEqual(result["picks"], [])
        self.assertEqual([r["round"] for r in result["history"]], [348])
        self.path.unlink()
        with self.assertLogs("lotto.pension", level="WARNING"):
            self.assertEqual(pension.snapshot(self.BEFORE)["draws"], self.draws.return_value)

    def test_initial_gpt_only_is_visible_until_close_and_can_be_completed_once(self):
        initial = {"349": {"GPT": self.PICKS["GPT"]}}
        self.path.write_text(json.dumps(initial, ensure_ascii=False), encoding="utf-8")
        self.assertEqual(
            pension.snapshot(self.BEFORE)["picks"], [{"model": "GPT", **self.PICKS["GPT"]}]
        )
        plan = self.cli()
        self.assertEqual((plan["status"], plan["round"]), ("ready", 349))
        self.assertEqual(plan["closes_at"], self.CLOSE.isoformat())
        self.assertNotIn("opens_at", plan)
        self.assertEqual(plan["existing_gpt"], self.PICKS["GPT"])
        self.assertEqual(plan["summary"]["to_round"], 348)
        with self.assertRaises(ValueError):
            weekly.append(350, self.PICKS)
        with self.assertRaises(ValueError):
            weekly.append(349, initial["349"])
        for change in [{"group": 4}, {"number": "000001"}, {"reason": "바꾼 설명"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                weekly.append(349, {**self.PICKS, "GPT": {**self.PICKS["GPT"], **change}})
        self.assertEqual(json.loads(self.path.read_bytes()), initial)
        self.assertEqual(
            self.cli(("--append", "--round", "349"), json.dumps(self.PICKS)),
            {"status": "appended", "round": 349},
        )
        self.assertEqual(json.loads(self.path.read_bytes()), {"349": self.PICKS})
        self.assertEqual(len(pension.snapshot(self.BEFORE)["picks"]), 2)
        self.assertEqual(self.cli()["round"], 350)
        with self.assertRaises(ValueError):
            weekly.append(349, self.PICKS)

    def test_incomplete_initial_record_is_never_scored_or_completed_late(self):
        initial = json.dumps({"349": {"GPT": self.PICKS["GPT"]}}).encode()
        self.path.write_bytes(initial)
        self.now.side_effect = [self.BEFORE, self.CLOSE]
        with self.assertRaises(ValueError):
            weekly.append(349, self.PICKS)
        self.now.side_effect = None
        self.now.return_value = self.DRAW
        self.draws.return_value.append(dict(self.draws.return_value[-1], round=349, draw_date="2027-01-07"))
        after = pension.snapshot(self.DRAW)
        self.assertEqual(after["history"], [])
        self.assertEqual(after["unscored"], [
            {"round": 349, "picks": [{"model": "GPT", **self.PICKS["GPT"]}]},
        ])
        self.assertEqual(after["picks"], [])
        self.assertEqual(self.cli()["round"], 351)
        with self.assertRaises(ValueError):
            weekly.append(349, self.PICKS)
        self.assertEqual(self.path.read_bytes(), initial)

    def test_initial_exception_does_not_accept_other_single_model_records(self):
        for model, round_no in (("Claude", 349), ("GPT", 350), ("GPT", 348)):
            self.path.write_text(json.dumps({str(round_no): {model: self.PICKS[model]}}))
            self.assertIsNone(self.cli())
            with self.assertLogs("lotto.pension", level="WARNING"):
                now = self.CLOSE + (round_no - 349) * pension.WEEK - timedelta(days=1)
                self.assertEqual(pension.snapshot(now)["picks"], [])

    def test_preview_is_read_only_and_excludes_bonus(self):
        plan = self.cli()
        self.assertEqual(plan["status"], "ready")
        self.assertEqual((plan["round"], plan["opens_at"]), (350, self.CLOSE.isoformat()))
        summary = plan["summary"]
        self.assertEqual((summary["from_round"], summary["to_round"]), (329, 348))
        self.assertEqual(summary["last_number"], "011232")
        self.assertEqual(summary["group_frequency"]["2"], 20)
        self.assertEqual(summary["position_frequency"][0]["9"], 0)
        self.assertEqual(summary["position_frequency"][0]["0"], 20)
        self.assertEqual(summary["position_frequency"][5]["2"], 20)
        self.assertEqual(summary["rounds_with_repeated_digits"], 20)
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_append_preserves_history_and_stays_hidden_until_cutoff(self):
        candidate = {**self.PICKS, "GPT": {"group": 3, "number": "000000", "reason": "모두 0입니다."}}
        args, body = ("--append", "--round", "350"), json.dumps(candidate, ensure_ascii=False)
        self.assertEqual(self.cli(args, body), {"status": "appended", "round": 350})
        saved = self.path.read_bytes()
        self.assertTrue(saved.startswith(self.original[:-2]))
        self.assertEqual(json.loads(saved), {"349": self.PICKS, "350": candidate})
        self.assertEqual(self.cli()["status"], "skip")
        self.assertIsNone(self.cli(args, body))
        self.assertEqual(self.path.read_bytes(), saved)
        self.assertEqual(pension.snapshot(self.BEFORE)["picks"][1]["number"], "987654")
        self.assertEqual(pension.snapshot(self.CLOSE)["picks"][1]["number"], "000000")

    def test_missing_or_delayed_draws_prevent_posting(self):
        for i in (-1, -10):
            rows = self.draws.return_value.copy()
            self.draws.return_value.pop(i)
            self.assertIsNone(self.cli())
            self.draws.return_value = rows
        self.draws.return_value = self.draws.return_value[-19:]
        self.assertIsNone(self.cli())
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_rejects_bad_ticket_duplicate_and_bad_reason(self):
        for change in [
            {"group": 6}, {"group": 0}, {"group": True}, {"group": "1"}, {"number": 123456},
            {"number": "12345"}, {"number": "12345a"}, {"number": "１２３４５６"},
            self.PICKS["Claude"], {"reason": "  "}, {"reason": "두\n줄"}, {"other": "필드"},
        ]:
            candidate = {**self.PICKS, "GPT": {**self.PICKS["GPT"], **change}}
            with self.subTest(change=change), self.assertRaises(ValueError):
                weekly.append(350, candidate)
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_invalid_history_and_other_writers(self):
        self.path.write_bytes(b'{"349": {},' + self.original[1:])
        self.assertIsNone(self.cli())
        self.path.write_bytes(self.original)
        temp = self.path.with_suffix(".json.new")
        temp.write_bytes(b"another writer")
        with self.assertRaises(FileExistsError):
            weekly.append(350, self.PICKS)
        self.assertEqual(temp.read_bytes(), b"another writer")

    def test_wrong_target_concurrent_close_and_failed_replace(self):
        for target in (348, 349, 351):
            with self.assertRaises(ValueError):
                weekly.append(target, self.PICKS)
        with patch.object(weekly.os, "replace", side_effect=OSError("busy")), self.assertRaises(OSError):
            weekly.append(350, self.PICKS)
        self.now.side_effect = [self.BEFORE, self.CLOSE]
        with self.assertRaises(ValueError):
            weekly.append(350, self.PICKS)
        self.assertEqual(self.path.read_bytes(), self.original)
        self.assertFalse(self.path.with_suffix(".json.new").exists())
