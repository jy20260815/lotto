"""연금복권 공개 당첨 자료와 갱신 경계를 검사한다. 실제 네트워크와 이용자 DB는 사용하지 않는다."""

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from lotto import pension_draws as draws


class PensionDataTest(unittest.TestCase):
    def test_official_records_preserve_group_and_leading_zeroes(self):
        records = draws.load_draws()
        self.assertGreaterEqual(len(records), 348)
        self.assertEqual(records[0], {
            "round": 1, "draw_date": "2020-05-07", "group": 4, "number": "162132", "bonus": "278239",
        })
        self.assertEqual(records[332], {
            "round": 333, "draw_date": "2026-09-17", "group": 4, "number": "008973", "bonus": "050305",
        })
        self.assertEqual(records[347], {
            "round": 348, "draw_date": "2026-12-31", "group": 4, "number": "919223", "bonus": "649555",
        })


class PensionUpdateTest(unittest.TestCase):
    # 2회 추첨 시각을 UTC로 전달해 한국 시간과의 경계도 확인한다.
    SECOND = datetime(2020, 5, 14, 10, 5, tzinfo=timezone.utc)
    FIRST_DRAW = {"round": 1, "draw_date": "2020-05-07", "group": 4, "number": "162132", "bonus": "278239"}
    SECOND_DRAW = {"round": 2, "draw_date": "2020-05-14", "group": 2, "number": "450558", "bonus": "154457"}
    MAIN = {"psltEpsd": 2, "psltRflYmd": "20200514", "psltSn": 1, "wnBndNo": "2", "wnRnkVl": "450558"}
    BONUS = {"psltEpsd": 2, "psltRflYmd": "20200514", "psltSn": 8, "wnBndNo": None, "wnRnkVl": "154457"}

    def setUp(self):
        self.file = Path(self.enterContext(tempfile.TemporaryDirectory())) / "draws.json"
        self.enterContext(patch.object(draws, "DRAW_FILE", self.file))
        self.original = json.dumps([self.FIRST_DRAW]).encode()
        self.file.write_bytes(self.original)
        self.get = self.enterContext(patch.object(draws, "_get_with_retry"))
        self.get.return_value.json.return_value = {"data": {"result": [self.BONUS, self.MAIN]}}

    def test_incremental_fetch_at_draw_and_idempotence(self):
        self.assertEqual(draws.update(self.SECOND - timedelta(seconds=1)), 0)
        self.get.assert_not_called()
        self.assertEqual(draws.update(self.SECOND), 1)
        self.assertEqual(self.get.call_args.kwargs["params"], {"srchStrPsltEpsd": 2, "srchEndPsltEpsd": 2})
        self.assertEqual(draws.load_draws(), [self.FIRST_DRAW, self.SECOND_DRAW])
        self.get.reset_mock()
        self.assertEqual(draws.update(self.SECOND + timedelta(days=6)), 0)
        self.get.assert_not_called()

    def test_order_and_leading_zeroes(self):
        rows = [dict(self.BONUS, wnRnkVl="000007"), {"psltSn": 2}, dict(self.MAIN, wnRnkVl="000000")]
        self.assertEqual(draws._parse(rows, 2, 2), [dict(self.SECOND_DRAW, number="000000", bonus="000007")])

    def test_partial_response_cannot_replace_existing_draws(self):
        for records in [
            None, [], [self.MAIN], [self.BONUS], [self.MAIN, self.MAIN, self.BONUS],
            [dict(self.MAIN, wnRnkVl="12345"), self.BONUS], [dict(self.MAIN, wnBndNo="0"), self.BONUS],
            [self.MAIN, dict(self.BONUS, wnRnkVl="１２３４５６")], [self.MAIN, dict(self.BONUS, wnRnkVl=123456)],
            [self.MAIN, dict(self.BONUS, psltRflYmd="20200515")], [self.MAIN, dict(self.BONUS, psltEpsd=3)],
        ]:
            with self.subTest(records=records):
                self.get.return_value.json.return_value = {"data": {"result": records}}
                with self.assertRaises(ValueError):
                    draws.update(self.SECOND)
                self.assertEqual(self.file.read_bytes(), self.original)

    def test_delayed_result_does_not_write_a_partial_batch(self):
        with self.assertRaises(ValueError):
            draws.update(self.SECOND + timedelta(weeks=1))
        self.assertEqual(self.file.read_bytes(), self.original)

    def test_reject_damaged_file_before_any_request(self):
        for row in [dict(self.FIRST_DRAW, group=True), self.SECOND_DRAW, dict(self.FIRST_DRAW, round=True)]:
            with self.subTest(row=row):
                self.file.write_text(json.dumps([row]), encoding="utf-8")
                with self.assertRaises(ValueError):
                    draws.update(self.SECOND)
                self.get.assert_not_called()

    def test_failed_download_or_replace_preserves_local_file(self):
        self.get.return_value.json.side_effect = ValueError("maintenance")
        with self.assertRaises(ValueError):
            draws.update(self.SECOND)
        self.assertEqual(self.file.read_bytes(), self.original)
        self.get.return_value.json.side_effect = None
        with patch.object(draws.os, "replace", side_effect=OSError("busy")), self.assertRaises(OSError):
            draws.update(self.SECOND)
        self.assertEqual(self.file.read_bytes(), self.original)
        self.assertFalse(self.file.with_suffix(".json.new").exists())
