"""Offline checks for QR authorisation, channel-only reading and account isolation."""
import asyncio
import base64
import datetime as dt
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace as Obj
import unittest
from unittest.mock import AsyncMock, Mock, patch

from multidict import CIMultiDict
from telethon import errors, functions, types

from runtime import telegram_account as accounts
from runtime import telegram_gateway as gateway
from runtime import telegram_reader as tg


APP = {"apiId": 123, "apiHash": "a" * 32}
USER = Obj(bot=False, id=7, access_hash=9)
NOW = dt.datetime.now(dt.timezone.utc)


def client():
    qr = Obj(url="tg://login?token=offline", wait=AsyncMock(return_value=USER), recreate=AsyncMock())
    return Obj(connect=AsyncMock(), is_connected=lambda: True, qr_login=AsyncMock(return_value=qr),
               qr=qr, sign_in=AsyncMock(return_value=USER), get_me=AsyncMock(return_value=USER),
               log_out=AsyncMock(return_value=True), disconnect=AsyncMock(),
               session=Obj(save=lambda: "offline" * 6))


async def until(predicate):
    async with asyncio.timeout(3):
        while not predicate():
            await asyncio.sleep(0.005)


class AccountTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.var = Path(tmp.name).resolve()
        self.qr, self.read = client(), client()
        self.factory = Mock(side_effect=[self.qr, self.read])
        self.a = accounts.TelegramAccount(self.var, self.factory)
        self.addAsyncCleanup(self.a.close)

    async def link(self):
        await self.a.start("owner", APP, None)
        await self.a.login.task
        self.assertEqual(self.a.status("owner"), {"state": "linked", "error": ""})
        self.qr.disconnect.assert_awaited_once()
        self.qr.log_out.assert_not_awaited()

    async def test_validate_app_before_network(self):
        for data in [{}, dict(APP, apiId="0"), dict(APP, apiId=True), dict(APP, apiId="2147483648"),
                     dict(APP, apiHash="z" * 32), dict(APP, apiHash=4)]:
            with self.assertRaisesRegex(tg.Unavailable, "api_invalid"):
                await self.a.start("owner", data, None)
        self.factory.assert_not_called()

    async def test_qr_rotation_owner_password_retry_and_restore(self):
        ready = asyncio.Event()
        async def scan():
            if not self.qr.qr.recreate.await_count:
                raise TimeoutError
            await ready.wait()
            raise errors.SessionPasswordNeededError(None)
        self.qr.qr.wait.side_effect = scan
        self.qr.sign_in.side_effect = [errors.PasswordHashInvalidError(None), USER]
        key = (await self.a.start("owner", APP, None))["key"]
        await until(lambda: self.qr.qr.wait.await_count == 2)
        self.assertEqual(self.a.status("other", key), {"state": "busy"})
        self.assertEqual(self.a.status("owner"), {"state": "busy"})
        self.assertTrue(self.a.status("owner", key)["image"].startswith("data:image/png;base64,"))
        with self.assertRaisesRegex(tg.Unavailable, "busy"):
            await self.a.start("owner", APP, None)
        with self.assertRaisesRegex(tg.Unavailable, "expired"):
            await self.a.answer("other", key)
        ready.set()
        await until(lambda: self.a.login.state == "password")
        await self.a.answer("owner", key, "first-try")
        await until(lambda: self.a.login.error == "password_invalid")
        self.assertEqual(self.a.status("owner", key)["image"], "")
        await self.a.answer("owner", key, "second-try")
        await self.a.login.task
        self.assertIsNone(self.a.login.password)
        self.assertIsNone(self.a.client)
        self.assertEqual(self.a.status("other"), {"state": "other"})
        self.assertEqual(self.a.status("owner")["state"], "linked")
        self.assertEqual(set(json.loads(self.a.path.read_text("utf8"))), {"apiId", "apiHash", "session", "owner"})
        if os.name == "posix":
            self.assertEqual(self.a.path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.a.path.parent.stat().st_mode & 0o777, 0o700)
        restored = accounts.TelegramAccount(self.var, self.factory)
        self.assertEqual(restored.status("owner")["state"], "linked")
        with self.assertRaisesRegex(tg.Unavailable, "login"):
            await restored.logout("other", None)
        self.assertEqual(await restored.logout("owner", None), {"state": "idle", "error": ""})
        self.read.log_out.assert_awaited_once()
        self.assertFalse(self.a.path.exists())

    async def test_cancel_pending_qr(self):
        self.qr.qr.wait.side_effect = asyncio.Event().wait
        key = (await self.a.start("owner", APP, None))["key"]
        await until(lambda: self.a.login.state == "scan")
        with self.assertRaisesRegex(tg.Unavailable, "expired"):
            await self.a.answer("owner", "wrong")
        await self.a.answer("owner", key)
        self.assertEqual(self.a.status("owner")["state"], "idle")
        self.assertFalse(self.a.path.exists())
        self.qr.disconnect.assert_awaited_once()

    async def test_failed_persistence_revokes_and_hides_errors(self):
        with patch.object(self.a, "_save", side_effect=OSError("sensitive")):
            await self.a.start("owner", APP, None)
            await self.a.login.task
        self.qr.log_out.assert_awaited_once()
        self.assertEqual(self.a.status("owner"), {"state": "idle", "error": "storage"})
        self.assertFalse(self.a.path.exists())

    async def test_no_direct_connection_on_invalid_proxy(self):
        await self.link()
        with self.assertRaisesRegex(tg.Unavailable, "proxy"):
            await self.a.use("owner", False, AsyncMock())
        self.assertEqual((await self.a.logout("owner", False))["error"], "local_only")
        self.assertFalse(self.a.path.exists())
        self.assertEqual(self.factory.call_count, 1)
        self.read.connect.assert_not_awaited()

    async def test_revoke_only_owner_session_and_drop_handles(self):
        await self.link()
        key = self.a.reader.remember("news", "channel", None)
        op = AsyncMock(side_effect=errors.SessionRevokedError(None))
        with self.assertRaisesRegex(tg.Unavailable, "login"):
            await self.a.use("other", None, op)
        op.assert_not_called()
        with self.assertRaisesRegex(tg.Unavailable, "revoked"):
            await self.a.use("owner", None, op)
        self.assertFalse(self.a.path.exists())
        self.assertNotIn(key, self.a.reader.handles)
        self.read.disconnect.assert_awaited_once()

    async def test_disk_failure_shows_error_and_allows_logout_retry(self):
        await self.link()
        with patch.object(Path, "unlink", side_effect=PermissionError()), self.assertRaisesRegex(tg.Unavailable, "storage"):
            await self.a.logout("owner", None)
        self.read.disconnect.assert_awaited_once()
        self.read.log_out.assert_awaited_once()
        self.assertEqual(self.a.status("owner"), {"state": "linked", "error": "storage"})
        with self.assertRaisesRegex(tg.Unavailable, "storage"):
            await self.a.use("owner", None, AsyncMock())
        await self.a.logout("owner", False)
        self.assertFalse(self.a.path.exists())

    async def test_rate_limit_keeps_session_and_suppresses_retry(self):
        await self.link()
        self.read.get_me.side_effect = errors.FloodWaitError(None, capture=19)
        for _ in range(2):
            with self.assertRaisesRegex(tg.Unavailable, "rate"):
                await self.a.use("owner", None, AsyncMock())
        self.assertTrue(self.a.path.is_file())
        self.read.get_me.assert_awaited_once()
        self.assertGreater(self.a.until, 0)

    async def test_late_response_after_logout_is_discarded(self):
        await self.link()
        gate = asyncio.Event()
        op = AsyncMock(side_effect=lambda c: None)
        async def search(c):
            await op(c)
            await gate.wait()
            return "late result"
        task = asyncio.create_task(self.a.use("owner", None, search))
        await until(lambda: op.await_count > 0)
        await self.a.logout("owner", None)
        gate.set()
        with self.assertRaisesRegex(tg.Unavailable, "login"):
            await task


class ReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.r = tg.Reader()
        self.peer = types.Channel(51, "News", types.ChatPhotoEmpty(), NOW, broadcast=True,
                                  username="NeWs", access_hash=101)
        self.c = AsyncMock(return_value=Obj(peer=types.PeerChannel(51), chats=[self.peer]))

    async def test_client_accepts_only_qr_updates_and_never_requests_differences(self):
        for login in (True, False):
            c = tg.make_client(APP, None, login=login)
            self.assertEqual(c._no_updates, not login)
            c._dispatch_update = AsyncMock()
            c.is_connected = Mock(side_effect=[True, True, True, False])
            for packet in [types.UpdatesTooLong(), types.UpdateShort(types.UpdateLoginToken(), NOW),
                           types.Updates([types.UpdateLoginToken(), types.UpdateConfig()], [], [], NOW, 4)]:
                c._updates_queue.put_nowait(packet)
            with patch.object(tg.ChannelClient, "__call__", new_callable=AsyncMock) as rpc:
                self.assertIs(await c._on_login(USER), USER)
                await c._update_loop()
                rpc.assert_not_awaited()
            self.assertEqual(c._dispatch_update.await_count, 2 if login else 0)
            self.assertTrue(all(isinstance(a[0][0], types.UpdateLoginToken) for a in c._dispatch_update.await_args_list))

    async def test_broadcast_only_and_protected_content_ignored(self):
        for field, bad, error in [("username", "other", "not_channel"), ("broadcast", False, "not_channel"),
                                  ("noforwards", True, "protected")]:
            with patch.object(self.peer, field, bad), self.assertRaisesRegex(tg.Unavailable, error):
                await self.r.history(self.c, "news", "", 0)
        self.c.return_value.peer = types.PeerUser(51)
        with self.assertRaisesRegex(tg.Unavailable, "not_channel"):
            await self.r.history(self.c, "news", "", 0)
        self.c.get_messages.assert_not_awaited()

    async def test_latest_api_page_uses_forty_original_messages_and_keeps_cursor(self):
        self.c.get_messages.return_value = [
            types.Message(i, types.PeerChannel(51), date=NOW, message="Post") for i in range(100,59,-1)]
        page = await self.r.history(self.c, "news", "", 101)
        self.c.get_messages.assert_awaited_once_with(self.peer,limit=41,offset_id=101,search=None,wait_time=0)
        self.assertEqual((len(page["rows"]), page["next"], page["more"]), (40, "61", True))

    async def test_history_page_preserves_buttons_dates_and_thumbnail_handles(self):
        photo = types.Photo(55, 9, b"ref", NOW, [types.PhotoSize("m", 300, 300, 10)], 1)
        rows = [types.Message(i, types.PeerChannel(51), date=NOW, message="标题📌说明",
                  entities=[types.MessageEntityTextUrl(4, 2, "https://telegra.ph/example")],
                  reply_markup=types.ReplyInlineMarkup([types.KeyboardInlineButtonRow([
                      types.KeyboardInlineButton("访问", types.InlineButtonTypeUrl("https://example.org/"))])]),
                  media=types.MessageMediaPhoto(photo=photo)) for i in range(29, 8, -1)]
        rows[2].noforwards = True
        rows[4].peer_id = types.PeerChannel(999)
        self.c.get_messages.return_value = rows
        page = await self.r.history(self.c, "news", "标题", 30)
        self.assertEqual((len(page["rows"]), page["next"], page["more"]), (18, "10", True))
        self.assertIsInstance(self.c.await_args.args[0], functions.contacts.ResolveUsernameRequest)
        self.c.get_messages.assert_awaited_once_with(self.peer, limit=21, offset_id=30, search="标题", wait_time=0)
        row = page["rows"][0]
        self.assertEqual(row["buttons"], [["访问", "https://example.org/"]])
        self.assertEqual(row["urls"], [["说明", "https://telegra.ph/example"]])
        key = row["cover"]
        for bad, allowed in [(page["handle"], {"news"}), (key, set()), ("123", {"news"})]:
            with self.assertRaisesRegex(tg.Unavailable, "expired"):
                await self.r.cover(self.c, bad, allowed)
        self.c.download_media.return_value = b"\xff\xd8jpeg"
        self.assertTrue((await self.r.cover(self.c, key, {"news"}))["image"].startswith("data:image/jpeg;"))
        self.c.download_media.return_value = b"not a JPEG"
        with self.assertRaisesRegex(tg.Unavailable, "no_cover"):
            await self.r.cover(self.c, key, {"news"})
        self.r.clear()
        self.assertFalse(self.r.handles)

    async def test_sponsor_action_requires_a_matching_opaque_handle(self):
        key = self.r.remember("news", "channel", self.peer)
        ad = types.SponsoredMessage(title="Title", message="Body", button_text="Link",
                  url="https://example.org", random_id=b"test", sponsor_info="", additional_info="")
        self.c.return_value = Obj(messages=[ad])
        results = await self.r.sponsored(self.c, key, {"news"})
        target = results["messages"][0]["key"]
        self.assertNotIn("random_id", str(results))
        for click, kind in [(True, functions.messages.ClickSponsoredMessageRequest),
                            (False, functions.messages.ViewSponsoredMessageRequest)]:
            await self.r.impression(self.c, target, {"news"}, click)
            self.assertIsInstance(self.c.await_args.args[0], kind)
        with self.assertRaisesRegex(tg.Unavailable, "expired"):
            await self.r.impression(self.c, target, set(), True)



class GatewayTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.gw = gateway.TelegramGateway(Path(tmp.name).resolve(), 8000)
        self.gw.db.parent.mkdir()
        db = sqlite3.connect(self.gw.db)
        db.executescript("""
            CREATE TABLE users(userId,role,status,deletedAt,disabledAt);
            INSERT INTO users VALUES ('owner',1,'active',NULL,NULL),('staff',2,'active',NULL,NULL),
                                     ('old',1,'active',NULL,'2026'),('deleted',1,'active','2026',NULL);
            CREATE TABLE search_channels(channelId,isEnabled);
            INSERT INTO search_channels VALUES ('News',1),('hidden',0),('not/a/channel',1);
            CREATE TABLE global_settings(id,isProxyEnabled,proxyType,httpProxyHost,httpProxyPort);
            INSERT INTO global_settings VALUES (1,1,'socks5','proxy.example.org',1080);
        """)
        db.close()
        self.proxy = ("socks5", "proxy.example.org", 1080)
        self.token = self.bearer()
        self.headers = CIMultiDict({"Authorization": self.token, "X-CloudSaver-Action": "telegram",
                                    "Origin": "http://127.0.0.1:8008"})
        self.request = Obj(method="GET", headers=self.headers, path="/api/search", host="127.0.0.1:8008",
                           remote="127.0.0.1", query={"keyword": "media", "lastMessageId": "25"})
        self.reply = Obj(status=200, json=AsyncMock(return_value={"code": 0, "success": True}))
        self.session = Mock()
        self.session.get.return_value = AsyncMock(__aenter__=AsyncMock(return_value=self.reply))
        self.gw.account.settings = {"owner": "owner"}
        self.gw.account.use = AsyncMock(return_value={"rows": []})

    @staticmethod
    def bearer(owner="owner", role=1):
        data = json.dumps({"userId": owner, "role": role}).encode()
        return "Bearer test." + base64.urlsafe_b64encode(data).decode().rstrip("=") + ".test"

    async def test_check_active_admin_after_official_authentication(self):
        identity = await self.gw.identify(self.session, self.token)
        self.assertEqual(identity, ("owner", {"news"}, self.proxy))
        self.assertFalse(self.session.get.call_args.kwargs["allow_redirects"])
        for token in ["invalid", self.bearer(role=2), self.bearer("staff"), self.bearer("old"), self.bearer("deleted")]:
            with self.assertRaisesRegex(tg.Unavailable, "admin"):
                await self.gw.identify(self.session, token)
        self.reply.status = 401
        with self.assertRaisesRegex(tg.Unavailable, "admin"):
            await self.gw.identify(self.session, self.token)
        self.reply.status = 200
        self.reply.json.return_value = {"code": 401, "success": False}
        with self.assertRaisesRegex(tg.Unavailable, "admin"):
            await self.gw.identify(self.session, self.token)

    async def test_scoped_internal_header_and_fixed_query(self):
        self.headers[gateway.HEADER] = "spoof"
        self.request.path = "/api/setting"
        self.assertIsNone(self.gw.begin(self.request, self.headers))
        self.assertNotIn(gateway.HEADER, self.headers)
        self.request.path = "/api/search"
        key = self.gw.begin(self.request, self.headers)
        self.assertEqual(self.headers[gateway.HEADER], key)
        cases = [("192.168.1.1", "news"), ("127.0.0.1", "hidden"), ("127.0.0.1", "bad/url")]
        for self.request.remote, channel in cases:
            with self.assertRaisesRegex(tg.Unavailable, "admin"):
                await self.gw.fallback(self.request, {"channel": channel}, self.session)
        self.gw.account.use.assert_not_awaited()
        body = {"channel": "NEWS", "keyword": "injected", "before": 888}
        await self.gw.fallback(self.request, body, self.session)
        self.gw.account.use.assert_awaited_once_with("owner", self.proxy, self.gw.account.reader.history,
                                                     "news", "media", 25)
        with self.assertRaisesRegex(tg.Unavailable, "expired"):
            await self.gw.fallback(self.request, body, self.session)
        self.gw.account.generation += 1
        with self.assertRaisesRegex(tg.Unavailable, "admin"):
            await self.gw.fallback(self.request, body, self.session)
        self.gw.pending.clear()
        with self.assertRaisesRegex(tg.Unavailable, "admin"):
            await self.gw.fallback(self.request, body, self.session)

    async def test_only_arm_authenticated_queries_with_one_token_and_valid_cursor(self):
        self.request.query["lastMessageId"] = "-1"
        self.assertIsNone(self.gw.begin(self.request, self.headers))
        self.request.query.clear()
        self.headers.add("Authorization", self.token)
        self.assertIsNone(self.gw.begin(self.request, self.headers))
        self.headers["Authorization"] = self.token
        self.gw.account.settings = None
        self.assertIsNone(self.gw.begin(self.request, self.headers))
        self.assertFalse(self.gw.pending)

    async def test_protected_origin_and_consent_before_sending_app_data(self):
        self.gw.account.settings = None
        self.gw.account.start = AsyncMock()
        for origin, host, remote, valid in [
                ("https://nas.example.org", "nas.example.org", "192.168.1.3", True),
                ("http://127.0.0.1:8008", "127.0.0.1:8008", "127.0.0.1", True),
                ("http://100.64.1.2:8008", "100.64.1.2:8008", "100.96.1.1", True),
                ("http://100.64.1.2:8008", "100.64.1.2:8008", "192.168.1.1", False),
                ("http://192.168.0.2", "192.168.0.2", "192.168.0.3", False),
                ("https://other.example.org", "nas.example.org", "127.0.0.1", False),
                ("", "localhost", "127.0.0.1", False)]:
            self.headers["Origin"], self.request.host, self.request.remote = origin, host, remote
            data = await self.gw.action(self.request, "status", {}, self.session)
            self.assertEqual(data["canManage"], valid)
            with self.assertRaisesRegex(tg.Unavailable, "consent" if valid else "secure"):
                await self.gw.action(self.request, "start", APP, self.session)
        self.gw.account.start.assert_not_awaited()

    async def test_post_only_no_query_and_sanitised_errors(self):
        r = self.request
        r.path = gateway.PREFIX + "status"
        r.content_type, r.content_length, r.query_string = "application/json", 2, ""
        r.read = AsyncMock(return_value=b"{}")
        for r.method, r.query_string, r.content_length in [
            ("GET", "", 2), ("POST", "param=example", 2), ("POST", "", 8192), ("POST", "", None)
        ]:
            response = await self.gw.handle(r, self.session)
            self.assertEqual(response.status, 400)
            self.assertIn("no-store", response.headers["Cache-Control"])
        r.content_length = 2
        self.session.get.side_effect = RuntimeError("must never be returned")
        response = await self.gw.handle(r, self.session)
        self.assertEqual(json.loads(response.body), {"error": "unavailable"})
        self.assertEqual(response.status, 503)
