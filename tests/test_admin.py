"""합성 인증 정보와 합성 응답으로만 관리자 접근 조건을 확인한다."""

import hashlib
import io
import secrets
import sqlite3
import tempfile
import unittest
from collections import OrderedDict
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from lotto import admin
from lotto.web import app


class AdminPageTest(unittest.TestCase):
    def setUp(self):
        self.code = secrets.token_hex(16)
        self.verifier = hashlib.sha256(self.code.encode("ascii")).hexdigest()
        self.headers = {"Authorization": "Bearer " + self.code}
        self.client = self.enterContext(TestClient(app, base_url="https://testserver"))
        self.snapshot = self.enterContext(patch.object(admin.admin_reserve, "snapshot", return_value={
            "products": {"lotto": {"reason": "합성 비공개 설명"}}
        }))
        self.enterContext(patch.object(admin, "_attempts", OrderedDict()))
        self.expected = self.enterContext(patch.object(admin, "_verifier", return_value=self.verifier))

    def assert_private(self, response, status):
        self.assertEqual(response.status_code, status)
        self.assertIn("no-store", response.headers["Cache-Control"])
        self.assertEqual(response.headers["Referrer-Policy"], "no-referrer")
        self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])
        self.assertNotIn("set-cookie", response.headers)
        self.assertNotIn(self.code, response.text)
        self.assertNotIn(self.verifier, response.text)

    def test_html_and_assets_contain_no_private_data(self):
        page = self.client.get("/admin")
        self.assert_private(page, 200)
        self.assertIn('id="gate"', page.text)
        self.assertNotIn("https://", page.text)
        self.assertNotIn("/admin", self.client.get("/openapi.json").text)
        for path in ("/static/admin.css", "/static/admin.js"):
            asset = self.client.get(path)
            self.assertEqual(asset.status_code, 200)
            self.assertNotIn(self.code, asset.text)
            self.assertNotIn("합성 비공개 설명", asset.text)
        self.assertNotIn("합성 비공개 설명", page.text)
        self.assertEqual(self.client.get("/admin/reserve", headers=self.headers).status_code, 405)
        self.snapshot.assert_not_called()

    def test_missing_bad_or_ambiguous_header_does_not_read_files(self):
        for headers in ({}, {"Authorization": "Bearer " + secrets.token_hex(16)},
                        {"Authorization": "Bearer 1234"},
                        [("Authorization", "Bearer " + self.code)] * 2):
            response = self.client.post("/admin/reserve", headers=headers)
            self.assert_private(response, 401)
            self.assertFalse(response.content)
        self.assert_private(self.client.post("/admin/reserve?code=invalid", headers=self.headers), 403)
        self.assert_private(self.client.post("/admin/reserve", headers={
            **self.headers, "Sec-Fetch-Site": "cross-site"
        }), 403)
        self.snapshot.assert_not_called()

    def test_missing_or_corrupt_configuration_denies_access(self):
        for value in ("", "xyz", " " * 64):
            self.expected.return_value = value
            self.assert_private(self.client.post("/admin/reserve", headers=self.headers), 503)
        self.snapshot.assert_not_called()

    def test_authorization_is_for_one_request_only(self):
        response = self.client.post("/admin/reserve", headers=self.headers)
        self.assert_private(response, 200)
        self.assertEqual(response.json(), self.snapshot.return_value)
        self.assert_private(self.client.post("/admin/reserve"), 401)
        self.snapshot.assert_called_once_with()

    def test_bad_source_is_not_echoed(self):
        self.snapshot.side_effect = ValueError("합성 비공개 설명")
        response = self.client.post("/admin/reserve", headers=self.headers)
        self.assert_private(response, 503)
        self.assertFalse(response.content)

    def test_rate_limit_and_expiry(self):
        with patch.object(admin.time, "monotonic", return_value=100) as clock:
            for _ in range(10):
                self.assertEqual(self.client.post("/admin/reserve").status_code, 401)
            limited = self.client.post("/admin/reserve", headers={"X-Forwarded-For": "192.0.2.1"})
            self.assert_private(limited, 429)
            self.assertIn("retry-after", limited.headers)
            self.snapshot.assert_not_called()
            clock.return_value += 60
            self.assert_private(self.client.post("/admin/reserve", headers=self.headers), 200)


class RegisteredAdminTest(unittest.TestCase):
    def setUp(self):
        self.code = secrets.token_hex(16)
        self.headers = {"Authorization": "Bearer " + self.code}
        self.client = self.enterContext(TestClient(app, base_url="https://testserver"))
        self.mock_data = self.enterContext(patch.object(admin.admin_reserve, "snapshot", return_value={"ok": True}))
        self.enterContext(patch.object(admin, "_attempts", OrderedDict()))
        self.enterContext(patch.object(admin, "os", environ={"DATABASE_URL": "test-only"}))
        self.db = Path(self.enterContext(tempfile.TemporaryDirectory())) / "sample.db"
        self.connect = self.enterContext(patch.object(admin.picks, "_connect", side_effect=lambda: (
            sqlite3.connect(self.db), "?"
        )))

    def test_no_anonymous_database_access(self):
        self.assertEqual(self.client.post("/admin/initialize").status_code, 404)
        self.assertEqual(self.client.post("/admin/reserve").status_code, 401)
        self.assertEqual(self.client.post("/admin/reserve", headers={"Authorization": "Bearer wrong"}).status_code, 401)
        self.connect.assert_not_called()
        self.mock_data.assert_not_called()

    def test_empty_db_or_connection_error_does_not_unlock(self):
        for error in (False, True):
            if error:
                self.connect.side_effect = RuntimeError("temporary DB failure")
            res = self.client.post("/admin/reserve", headers=self.headers)
            self.assertEqual(res.status_code, 503)
            self.assertFalse(res.content)
        self.mock_data.assert_not_called()

    def test_only_registered_code_works_and_env_can_disable_it(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("CREATE TABLE reserve_admin (id INTEGER PRIMARY KEY, verifier TEXT NOT NULL)")
            db.execute("INSERT INTO reserve_admin VALUES (1, ?)", (hashlib.sha256(self.code.encode()).hexdigest(),))
            db.commit()
        wrong = {"Authorization": "Bearer " + secrets.token_hex(16)}
        self.assertEqual(self.client.post("/admin/reserve", headers=wrong).status_code, 401)
        self.assertEqual(self.client.post("/admin/reserve", headers=self.headers).status_code, 200)
        admin.os.environ["LOTTO_ADMIN_CODE_SHA256"] = ""
        self.assertEqual(self.client.post("/admin/reserve", headers=self.headers).status_code, 503)
        self.mock_data.assert_called_once_with()


class LocalAdminTest(unittest.TestCase):
    def test_launcher_uses_loopback_and_does_not_put_code_in_url(self):
        fake = secrets.token_hex(16)
        with (
            patch("sys.stdout", new_callable=io.StringIO) as terminal,
            patch("secrets.token_hex", return_value=fake),
            patch("webbrowser.open_new_tab") as browser,
            patch("uvicorn.Server.run") as serve,
            patch("threading.Timer") as timer,
        ):
            with self.assertRaises(SystemExit):
                admin.main()
            browser.assert_not_called()
            with patch.object(terminal, "isatty", return_value=True):
                admin.main()
            url = browser.call_args.args[0]
            self.assertRegex(url, r"^http://127\.0\.0\.1:\d+/admin$")
            self.assertIn(fake, terminal.getvalue().replace(" ", ""))
            serve.assert_called_once()
            self.assertEqual(timer.call_args.args[0], 600)
            timer.return_value.cancel.assert_called_once()

    def test_local_gate_has_its_own_verifier_and_no_public_apis(self):
        code = secrets.token_hex(16)
        verifier = hashlib.sha256(code.encode("ascii")).hexdigest()
        with TestClient(admin.local_app(verifier), base_url="http://127.0.0.1") as client, (
            patch.object(admin.admin_reserve, "snapshot", return_value={"example": True})
        ):
            self.assertEqual(client.get("/admin", headers={"host": "not-local.example"}).status_code, 400)
            for path in ("/", "/api/pension", "/static/app.js", "/openapi.json", "/data/ai_picks.json"):
                self.assertEqual(client.get(path).status_code, 404)
            for path in ("/admin", "/static/admin.css", "/static/admin.js"):
                self.assertEqual(client.get(path).status_code, 200)
            self.assertEqual(client.post("/admin/reserve").status_code, 401)
            result = client.post("/admin/reserve", headers={"Authorization": "Bearer " + code})
            self.assertEqual(result.json(), {"example": True})
