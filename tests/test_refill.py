"""로그인 및 정기 보충 게이트. 실제 Git·Orca·스케줄러를 실행하지 않는다."""

import io
import json
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from lotto import refill


class RefillTest(unittest.TestCase):
    JOB = "12345678-1234-1234-1234-123456789abc"

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.orca = root / "stub.txt"
        self.orca.touch()
        self.enterContext(patch.object(refill, "ROOT", root))
        self.enterContext(patch.object(refill, "LOG", root / "test.log"))
        self.enterContext(patch.object(refill, "CLAIM", root / "claim.log"))
        self.enterContext(patch.object(refill.subprocess, "run", side_effect=AssertionError("외부 실행 금지")))
        self.missing = self.enterContext(patch.object(refill, "missing", return_value=["lotto"]))
        self.command = self.enterContext(patch.object(refill, "command", side_effect=self.fake_command))
        self.task = {
            "id": self.JOB, "agentId": "codex", "enabled": True, "executionTargetType": "local",
            "workspaceId": "repo::" + root.as_posix(), "prompt": "python -m lotto.reserve lotto",
        }
        self.branch, self.origin, self.changes = "main", refill.ORIGIN, ""
        self.local, self.remote = "same", "same"
        self.runs, self.calls, self.plans = [], [], []
        self.status = "ready"

    def fake_command(self, *args, **kwargs):
        if args[0] == "git":
            return {
                "branch": self.branch, "remote": self.origin, "status": self.changes,
                "pull": "", "rev-parse": self.local if args[-1] == "HEAD" else self.remote,
            }[args[1]]
        if args[0] == sys.executable:
            self.assertIn("lotto.reserve", args)
            self.plans.append(args[-1])
            return json.dumps({"status": self.status, "targets": [1262]})
        self.assertEqual(args[0], str(self.orca))
        self.assertEqual(args[-3:], ("--environment", "local", "--json"))
        op = args[2] if args[1] == "automations" else args[1]
        self.calls.append(op)
        if op in ("show", "runs", "run"):
            self.assertIn(self.JOB, args)
        result = {
            "status": {"runtime": {"reachable": True}}, "show": {"automation": self.task},
            "runs": {"runs": self.runs}, "run": {"runId": "fake"},
        }[op]
        return json.dumps({"result": result})

    def invoke(self, *, login=False):
        args = ["--login", self.JOB, "--orca", str(self.orca)] if login else ["--precheck"]
        with patch.object(sys, "argv", ["refill", *args]), redirect_stdout(io.StringIO()):
            return refill.main()

    def test_full_stops_before_git_or_ai(self):
        self.missing.return_value = []
        self.assertEqual(self.invoke(login=True), 0)
        self.assertEqual(self.invoke(), 1)
        self.command.assert_not_called()
        self.assertFalse(refill.CLAIM.exists())

    def test_wrong_branch_remote_dirty_or_diverged(self):
        for field in ("branch", "origin", "changes", "local"):
            with self.subTest(field=field), patch.object(self, field, "other"):
                self.assertEqual(self.invoke(), 1)
                self.assertEqual(self.invoke(login=True), 0)
        self.assertFalse(self.calls or self.plans)

    def test_filled_by_pull_or_waiting_for_draw(self):
        self.missing.side_effect = [["lotto"], []]
        self.assertEqual(self.invoke(), 1)
        self.assertFalse(self.plans)
        self.missing.side_effect = None
        self.status = "wait"
        self.assertEqual(self.invoke(login=True), 0)
        self.assertEqual(self.plans, ["lotto"])
        self.assertFalse(self.calls or refill.CLAIM.exists())

    def test_busy_does_not_dispatch_or_claim(self):
        for status in ("running", "starting", "queued", "pending", "dispatching", "dispatched"):
            with self.subTest(status=status):
                self.runs = [{"status": "completed"}, {"status": status}]
                self.assertEqual(self.invoke(login=True), 0)
                self.assertIn("runs", self.calls)
                self.assertNotIn("run", self.calls)
                self.assertFalse(refill.CLAIM.exists())

    def test_refuses_mismatched_automation(self):
        for key, value in [
            ("enabled", False), ("agentId", "other"), ("workspaceId", "repo::wrong"),
            ("executionTargetType", "remote"), ("prompt", "another job"),
        ]:
            with self.subTest(key=key), patch.dict(self.task, {key: value}):
                self.assertEqual(self.invoke(login=True), 2)
        self.assertNotIn("run", self.calls)
        self.assertFalse(refill.CLAIM.exists())

    def test_login_only_checks_missing_product_and_blocks_repeat(self):
        self.missing.return_value = ["pension"]
        self.assertEqual(self.invoke(login=True), 0)
        self.assertEqual(self.plans, ["pension"])
        self.assertEqual(self.calls.count("run"), 1)
        self.assertEqual(self.invoke(), 1)
        self.assertEqual(self.invoke(login=True), 0)
        self.assertEqual(self.calls.count("run"), 1)

    def test_schedule_claim_blocks_login_and_repeat(self):
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(self.invoke(), 1)
        self.assertEqual(self.invoke(login=True), 0)
        self.assertNotIn("run", self.calls)

    def test_both_products_share_one_dispatch_after_quiet_period(self):
        self.assertEqual(self.invoke(), 0)
        self.enterContext(patch.object(refill.time, "time", return_value=time.time() + refill.QUIET_SECONDS + 60))
        self.plans.clear()
        self.missing.return_value = ["lotto", "pension"]
        self.assertEqual(self.invoke(login=True), 0)
        self.assertEqual(self.plans, ["lotto", "pension"])
        self.assertEqual(self.calls.count("run"), 1)
        self.assertEqual(self.invoke(), 1)

    def test_concurrent_claims_on_first_run_and_expiry(self):
        with ThreadPoolExecutor(max_workers=6) as pool:
            for now in (10000, 10000 + refill.QUIET_SECONDS):
                with patch.object(refill.time, "time", return_value=now):
                    self.assertEqual(sum(pool.map(lambda _: refill.claim(), range(6))), 1)

    def test_command_error_prevents_dispatch(self):
        self.command.side_effect = RuntimeError("git unavailable")
        self.assertEqual(self.invoke(login=True), 2)
        self.assertFalse(refill.CLAIM.exists())
