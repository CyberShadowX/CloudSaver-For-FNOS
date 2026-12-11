"""Wizard login account: request file, application through the backend, gateway sign-up block."""
from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from runtime import account
from runtime import supervisor as native
import setup_runtime as setup

WORK = ROOT / "work/test-account"


def temporary_root(test) -> Path:
    WORK.mkdir(parents=True, exist_ok=True)
    temporary = tempfile.TemporaryDirectory(prefix="case-", dir=WORK)
    test.addCleanup(temporary.cleanup)
    return Path(temporary.name).resolve()


class RequestTests(unittest.TestCase):
    def setUp(self):
        self.var = temporary_root(self)

    def test_validation_follows_upstream_limits(self):
        for username in ("abc", "admin_1", "a.b-c@d", "u" * 20):
            account.validate(username, "secret1")
        for username in ("ab", "u" * 21, "user name", "中文名", "", None):
            with self.assertRaises(account.AccountError):
                account.validate(username, "secret1")
        for password in ("12345", "p" * 65, "pass word", "密码123456", None):
            with self.assertRaises(account.AccountError):
                account.validate("admin", password)
        account.validate("admin", "!#$%&'()*+,-./:;<=>?@[]^_`{|}~")

    def test_wizard_values_become_one_private_request_that_is_deleted_when_read(self):
        self.assertFalse(account.save_request(self.var, {"OTHER": "x"}))
        self.assertIsNone(account.take_request(self.var))
        self.assertTrue(account.save_request(self.var, {"wizard_username": " admin ", "wizard_password": "secret1"}))
        path = account.request_path(self.var)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
        self.assertEqual(account.read_status(self.var)["state"], "pending")
        self.assertEqual(account.take_request(self.var), ("admin", "secret1"))
        self.assertFalse(path.exists())
        self.assertNotIn("secret1", account.status_path(self.var).read_text(encoding="utf-8"))

    def test_invalid_wizard_values_are_refused_before_anything_is_written(self):
        with self.assertRaisesRegex(account.AccountError, "invalid_account_password"):
            account.save_request(self.var, {"wizard_username": "admin", "wizard_password": "short"})
        self.assertFalse(account.request_path(self.var).exists())

    def test_tampered_request_is_deleted_and_reported(self):
        (self.var / "private").mkdir()
        account.request_path(self.var).write_text('{"username": "a", "password": "b"}', encoding="utf-8")
        with self.assertRaisesRegex(account.AccountError, "account_apply_failed"):
            account.take_request(self.var)
        self.assertFalse(account.request_path(self.var).exists())

    def test_status_is_password_free_and_unknown_states_are_not_echoed(self):
        self.assertEqual(account.read_status(self.var), {"state": "unknown", "message": ""})
        account.record_status(self.var, "something_else")
        self.assertEqual(account.read_status(self.var)["state"], "account_apply_failed")
        account.record_status(self.var, "ready")
        self.assertEqual(account.read_status(self.var), {"state": "ready", "message": ""})

    def test_wizard_values_never_reach_child_environments(self):
        keys = account.wizard_environment_keys({"wizard_password": "x", "wizard_username": "y", "PATH": "/bin"})
        self.assertEqual(sorted(keys), ["wizard_password", "wizard_username"])


class ApplyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.var = temporary_root(self)
        self.config = type("SyntheticConfig", (), {"var": self.var})()
        self.logger = logging.Logger("synthetic.account")
        self.calls = []

    def pending(self, username="admin", password="secret1"):
        account.save_request(self.var, {"wizard_username": username, "wizard_password": password})

    async def run_apply(self, administrators, *, update=None, register="ready", admin_code="230713"):
        async def helper(request):
            self.calls.append(request)
            if request["action"] == "inspect":
                return {"ok": True, "administrators": administrators, "adminCode": admin_code}
            return update or {"ok": True}

        async def registered(username, password, code):
            self.calls.append({"register": username, "password": password, "code": code})
            return register

        return await native.apply_account(self.config, self.logger, helper=helper, register=registered)

    async def test_nothing_pending_does_nothing(self):
        self.assertIsNone(await self.run_apply([]))
        self.assertEqual(self.calls, [])

    async def test_first_administrator_is_registered_with_the_database_admin_code(self):
        self.pending()
        self.assertEqual(await self.run_apply([], admin_code="654321"), "ready")
        self.assertEqual(self.calls[-2], {"register": "admin", "password": "secret1", "code": "654321"})
        self.assertEqual(self.calls[-1], {"action": "close_registration"})
        self.assertFalse(account.request_path(self.var).exists())
        self.assertEqual(account.read_status(self.var)["state"], "ready")

    async def test_existing_single_administrator_is_reset_and_renamed(self):
        self.pending("newname", "secret2")
        self.assertEqual(await self.run_apply(["oldname"]), "ready")
        self.assertEqual(self.calls[-1], {"action": "update", "target": "oldname",
                                          "username": "newname", "password": "secret2"})

    async def test_matching_administrator_is_chosen_and_ambiguity_is_reported(self):
        self.pending("second")
        await self.run_apply(["first", "second"])
        self.assertEqual(self.calls[-1]["target"], "second")
        self.calls.clear()
        self.pending("third")
        self.assertEqual(await self.run_apply(["first", "second"]), "account_admin_ambiguous")
        self.assertEqual([call["action"] for call in self.calls], ["inspect"])

    async def test_failures_are_recorded_and_the_password_file_is_still_removed(self):
        self.pending()
        self.assertEqual(await self.run_apply(["admin2"], update={"ok": False, "error": "username_taken"}),
                         "account_username_taken")
        self.pending()

        async def broken(_request):
            raise OSError("synthetic node failure")

        state = await native.apply_account(self.config, self.logger, helper=broken)
        self.assertEqual(state, "account_apply_failed")
        self.assertFalse(account.request_path(self.var).exists())
        self.assertIn("CloudSaver", account.read_status(self.var)["message"])


class GatewayAccountTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = temporary_root(self)
        frontend = self.root / "frontend"
        frontend.mkdir()
        (frontend / "index.html").write_text("<title>Synthetic</title>", encoding="utf-8")
        self.var = self.root / "var"
        self.var.mkdir()
        self.seen = []
        backend = web.Application()

        async def handler(request):
            self.seen.append(request.path)
            return web.json_response({"path": request.path})

        backend.router.add_route("*", "/{tail:.*}", handler)
        self.backend = TestServer(backend)
        await self.backend.start_server(access_log=None)
        application = native.create_app(frontend, self.backend.port, logging.Logger("synthetic"), self.var)
        self.server = TestServer(application)
        await self.server.start_server(access_log=None)
        self.client = TestClient(self.server, cookie_jar=aiohttp.DummyCookieJar())
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        await self.backend.close()

    async def test_public_sign_up_and_reset_code_never_reach_the_backend(self):
        for path in ("/api/user/register", "/api/user/register/", "/api/user/get-overwrite-code",
                     "/api/user/Register", "/api/user/REGISTER", "/api//user//register", "/api/user/%52egister",
                     "/api/user/Get-Overwrite-Code", "/api/user/anything-else"):
            response = await self.client.post(path, json={"username": "x", "password": "y", "registerCode": "9527"})
            self.assertEqual(response.status, 403)
            body = await response.json()
            self.assertFalse(body["success"])
            self.assertIn("安装向导", body["message"])
        login = await self.client.post("/api/user/login", json={})
        self.assertFalse(native.blocked_user_path("/api/user/login/"))
        self.assertFalse(native.blocked_user_path("/api/search"))
        self.assertEqual((await login.json())["path"], "/user/login")
        self.assertEqual(self.seen, ["/user/login"])

    async def test_account_status_endpoint_reports_without_secrets(self):
        account.save_request(self.var, {"wizard_username": "admin", "wizard_password": "secret1"})
        response = await self.client.get("/_CloudSaver/account")
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        body = await response.json()
        self.assertEqual(body["state"], "pending")
        self.assertNotIn("secret1", json.dumps(body))
        self.assertNotIn("admin", json.dumps(body))
        post = await self.client.post("/_CloudSaver/account")
        self.assertEqual(post.status, 405)


class ArchitectureTests(unittest.TestCase):
    def test_musl_loader_follows_cpu(self):
        for machine in ("x86_64", "AMD64"):
            self.assertEqual(native.musl_loader(machine), "lib/ld-musl-x86_64.so.1")
        for machine in ("aarch64", "arm64", "ARM64"):
            self.assertEqual(native.musl_loader(machine), "lib/ld-musl-aarch64.so.1")
        with self.assertRaises(ValueError):
            native.musl_loader("mips")

    def test_arm_runtime_launcher_uses_the_aarch64_loader(self):
        root = temporary_root(self)
        runtime = root / "var/runtime"
        for name in ("app/.env.example", "app/release-content.local.default.json"):
            path = runtime / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("JWT_SECRET=x\n" if name.endswith("example") else "{}", encoding="utf-8")
        setup.initialize_state(root / "var", runtime, "lib/ld-musl-aarch64.so.1")
        launcher = (root / "var/bin/node").read_text(encoding="utf-8")
        self.assertIn("ld-musl-aarch64.so.1", launcher)
        self.assertNotIn("x86_64", launcher)
        with self.assertRaisesRegex(setup.SetupError, "unsupported_runtime_loader"):
            setup.verify_runtime(runtime, "sha256:" + "a" * 64, "lib/other.so")


if __name__ == "__main__":
    unittest.main()
