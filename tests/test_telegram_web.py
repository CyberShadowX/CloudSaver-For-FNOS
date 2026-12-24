"""No live account, database, Docker daemon or internet access required."""
import asyncio
import base64
from io import BytesIO
import json
from pathlib import Path
import secrets
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock
import zipfile

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from multidict import CIMultiDict

from runtime import telegram_gateway as gateway
from runtime import telegram_web as bridge
from runtime.telegram_reader import Unavailable
from tools import build_package


ORIGIN = "chrome-extension://" + "a" * 32
HOST = "cloudsaver.internal:8008"
PHOTO = base64.b64encode(b"\xff\xd8\xff\xdc\xff\xd9").decode("ascii")


def row(mid="23", text="Series"):
    return {"id": mid, "text": text, "timestamp": 1740000000, "photo": PHOTO,
            "urls": [["item", "https://example.org/s/abc"], ["bad", "javascript:alert(1)"]],
            "buttons": [["More", "https://example.org/details"]]}


class DecodeTests(unittest.TestCase):
    def test_order_filter_and_limit(self):
        self.assertEqual(len(bridge.decode_rows([row(str(i)) for i in range(1, 41)], "", 0)), 40)
        with self.assertRaises(Unavailable):
            bridge.decode_rows([row(str(i)) for i in range(1, 42)], "", 0)
        rows = [row("101","Film"),row("99","Episodes"),row("100","Film")]
        self.assertEqual([r["id"] for r in bridge.decode_rows(rows, "", 0)],["101","100","99"])
        result = bridge.decode_rows(rows, "fiLM", 101)
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["id"],"100")
        self.assertEqual(len(result[0]["urls"]),1)
        self.assertEqual(len(bridge.decode_rows(rows,"more",0)),3)
        self.assertEqual(bridge.decode_rows(rows,"absent",0),[])
        self.assertTrue(result[0]["date"].endswith("+00:00"))

    def test_malformed_rows(self):
        for bad in [[],None,[{}],[row(),row()], [row()]*21, [row("2147483648")],
                    [row("12/45")], [row("11", "x"*8193)], [dict(row(), timestamp=1)],
                    [dict(row(), urls=[["x",1]])], [dict(row(), buttons=[[]])]]:
            with self.subTest(kind=type(bad)), self.assertRaises(Unavailable):
                bridge.decode_rows(bad,"",0)
        for bad in ("data:","/9j/!!!!", "x"*67890, None):
            self.assertNotIn("photo",bridge.decode_rows([dict(row(),photo=bad)],"",0)[0])

    def test_restricted_gateway_route(self):
        req = SimpleNamespace(method="GET", remote="172.21.0.7", query_string="", host=HOST,
                              headers=CIMultiDict({"Origin":ORIGIN}))
        self.assertTrue(bridge.bridge_origin(req))
        for key, value in [("method","POST"), ("remote","8.8.8.8"), ("host","nas:8008"),
                           ("query_string","x=1"),("remote",None)]:
            self.assertFalse(bridge.bridge_origin(SimpleNamespace(**{**vars(req),key:value})))
        for origin in ("https://evil.example.org","null",ORIGIN+".other"):
            req.headers["Origin"]=origin
            self.assertFalse(bridge.bridge_origin(req))
        req.headers["Origin"]=ORIGIN
        req.headers["X-Forwarded-Host"]=HOST
        self.assertFalse(bridge.bridge_origin(req))

    def test_clean_bundle_and_build_allowlist(self):
        with zipfile.ZipFile(BytesIO(bridge.browser_zip())) as archive:
            self.assertEqual(archive.namelist(),list(bridge.BUNDLE))
            self.assertTrue(all(entry.external_attr >> 16 == 0o100644 for entry in archive.infolist()))
            self.assertTrue(all("web-companion/"+name in build_package.SOURCES for name in archive.namelist()))
            manifest = json.loads(archive.read("extension/manifest.json"))
            self.assertEqual(manifest["version"],build_package.VERSION)
            self.assertEqual(set(manifest["permissions"]),{"alarms","storage","scripting"})
            self.assertNotIn("<all_urls>",manifest["host_permissions"])
            compose = archive.read("compose.yaml").decode()
            self.assertIn("cloudsaver.internal:host-gateway",compose)
            self.assertIn("CS_WEB_PASSWORD:?",compose)
            self.assertIn("CS_WEB_BIND:-127.0.0.1",compose)
            self.assertIn('SELKIES_FILE_TRANSFERS: "none"',compose)
            self.assertIn('SELKIES_ENABLE_CLIPBOARD: "false"',compose)
            self.assertNotIn("docker.sock",compose)
            self.assertNotIn("privileged:",compose)
            self.assertNotIn("remote-debugging",compose)
            self.assertRegex(compose,r"chromium@sha256:[a-f0-9]{64}")
            # Both the navigation URL and the profile check must use the requested channel.
            reader = archive.read("extension/reader.js").decode()
            self.assertIn("'#@' + channel", reader)
            self.assertIn("'t.me/' + channel", reader)
            for name in ("extension/reader.js", "extension/worker.js"):
                script = archive.read(name).decode()
                self.assertNotRegex(script, r"(?i)(?:@|t\.me/(?:s/)?)[a-z0-9_]{1,32}\b")
                self.assertNotRegex(script, r"""(?i)(?<!typeof )\bchannel\s*(?:[!=]==?|=)\s*['"`][a-z0-9_]{1,32}['"`]""")
                self.assertNotRegex(script, r"(?i)\b[a-z][a-z0-9_]{2,29}_\d+\b")


class WebTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.gw = gateway.TelegramGateway(self.root,18009)
        self.b = self.gw.browser
        self.addAsyncCleanup(self.b.close)
        self.owner="admin-a"
        self.key=secrets.token_hex(32)
        self.headers=CIMultiDict({"Authorization":"Bearer test.e30.test",
            "Origin":"http://127.0.0.1:8008","X-CloudSaver-Action":"telegram"})
        self.req=SimpleNamespace(path="/api/search",method="GET",headers=self.headers,
            host="127.0.0.1:8008",remote="127.0.0.1",query={})
        self.gw.identify=AsyncMock(return_value=(self.owner,{"demo_feed"},None))

    def hello(self,code=None,key=None):
        return {"type":"hello","device":key or self.key,"code":code}

    def connect(self):
        self.b.authenticate(self.hello(self.b.pair(self.owner)["code"]))

    async def test_pairing_expires_is_single_use_and_writes_only_digest(self):
        code = self.b.pair(self.owner)["code"]
        self.assertEqual(self.b.status("other")["state"],"busy")
        with self.assertRaisesRegex(Unavailable,"busy"):
            self.b.pair("other")
        self.b.deadline = 0
        with self.assertRaisesRegex(Unavailable,"web_denied"):
            self.b.authenticate(self.hello(code))
        self.connect()
        self.assertFalse(self.b.pairing)
        stored = json.loads(self.b.path.read_text(encoding="utf-8"))
        self.assertEqual(stored,{"owner":self.owner,"fingerprint":bridge.digest(self.key)})
        other = bridge.WebBrowser(self.root)
        self.assertEqual(other.status("admin-b"), {"state":"other"})
        self.assertEqual(other.status(self.owner)["error"],"web_offline")
        other.authenticate(self.hello())
        with self.assertRaisesRegex(Unavailable,"web_denied"):
            other.authenticate(self.hello(code,secrets.token_hex(32)))
        with self.assertRaisesRegex(Unavailable,"admin"):
            await other.unlink("admin-b")
        await other.unlink(self.owner)
        self.assertFalse(other.path.exists())
        with self.assertRaisesRegex(Unavailable,"web_denied"):
            other.authenticate(self.hello())

    async def test_pair_tries_cancel_and_redacted_status(self):
        old = self.b.pair(self.owner)["code"]
        new = self.b.pair(self.owner)["code"]
        self.assertNotIn(new,str(self.b.status(self.owner)))
        with self.assertRaisesRegex(Unavailable,"expired"):
            self.b.cancel(self.owner,old)
        with self.assertRaisesRegex(Unavailable,"expired"):
            self.b.cancel("admin-b",new)
        for _ in range(8):
            with self.assertRaisesRegex(Unavailable,"web_denied"):
                self.b.authenticate(self.hello(old))
        self.assertFalse(self.b.pairing)
        self.b.pair(self.owner)
        self.b.cancel(self.owner)
        self.assertIsNone(self.b.status(self.owner))

    async def test_api_and_web_modes_and_management_scope(self):
        action=self.gw.action
        consent={"consent":True}
        self.headers['Origin']="http://bad"
        with self.assertRaisesRegex(Unavailable,"secure"):
            await action(self.req,"web-pair",consent,None)
        self.headers["Origin"]="http://127.0.0.1:8008"
        with self.assertRaisesRegex(Unavailable,"consent"):
            await action(self.req,"web-pair",{},None)
        self.gw.account.settings={"owner":self.owner}
        with self.assertRaisesRegex(Unavailable,"busy"):
            await action(self.req,"web-pair",consent,None)
        self.gw.account.settings=None
        pending = await action(self.req,"web-pair",consent,None)
        with self.assertRaisesRegex(Unavailable,"busy"):
            await action(self.req,"start",consent,None)
        self.b.authenticate(self.hello(pending["code"]))
        status=await action(self.req,"status",{},None)
        self.assertEqual(status["state"],"web")
        self.assertFalse(status["online"])
        with self.assertRaisesRegex(Unavailable,"busy"):
            await action(self.req,"start",consent,None)
        await action(self.req,"web-unlink",{},None)
        self.assertEqual((await action(self.req,"status",{},None))["state"],"idle")

    async def test_admin_before_and_after_request(self):
        self.connect()
        history = self.b.history = AsyncMock(return_value={"rows":[]})
        def begin():
            self.gw.begin(self.req,self.headers)
        begin()
        self.gw.identify.return_value=("stranger",{"demo_feed"},None)
        with self.assertRaisesRegex(Unavailable,"admin"):
            await self.gw.fallback(self.req,{"channel":"demo_feed"},None)
        self.gw.identify.return_value=(self.owner,{"demo_feed"},None)
        with self.assertRaisesRegex(Unavailable,"admin"):
            await self.gw.fallback(self.req,{"channel":"disabled"},None)
        history.assert_not_awaited()
        begin()
        self.gw.identify.side_effect=[(self.owner,{"demo_feed"},None),(self.owner,set(),None)]
        with self.assertRaisesRegex(Unavailable,"admin"):
            await self.gw.fallback(self.req,{"channel":"demo_feed","title":"News"},None)
        history.assert_awaited_once_with("demo_feed","News","",0)
        begin()
        await self.b.unlink(self.owner)
        with self.assertRaisesRegex(Unavailable,"admin"):
            await self.gw.fallback(self.req,{"channel":"demo_feed"},None)

    async def socket(self):
        app = web.Application()
        app.router.add_get("/ws",self.b.socket)
        client = TestClient(TestServer(app,host="127.0.0.1"))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        ws=await client.ws_connect("/ws",headers={"Origin":ORIGIN,"Host":HOST})
        self.addAsyncCleanup(ws.close)
        return ws

    async def test_real_loopback_bridge_search_and_thumbnails(self):
        code=self.b.pair(self.owner)["code"]
        ws=await self.socket()
        await ws.send_json(self.hello(code))
        self.assertEqual(await ws.receive_json(timeout=2),{"type":"ready"})
        await ws.send_str("ping")
        self.assertEqual(await ws.receive_str(timeout=2),"pong")
        self.req.query={"keyword":"seriEs"}
        self.gw.begin(self.req,self.headers)
        task=asyncio.create_task(self.gw.fallback(self.req, {"channel":"demo_feed","title":"News"},None))
        request=await ws.receive_json(timeout=2)
        self.assertEqual(set(request),{"type","ticket","title","channel","before","limit"})
        self.assertEqual((request["before"], request["limit"]),(0,40))
        self.assertEqual(request["channel"],"demo_feed")
        self.assertTrue(self.b.online)
        await ws.send_json({"type":"result","ticket":"wrong","channel":"demo_feed","rows":[row("2")]})
        await ws.send_json({**request,"type":"result","rows":[row(),row("1","other")]})
        result=await asyncio.wait_for(task,2)
        self.assertEqual(result["source"],"web")
        self.assertEqual([r["id"] for r in result["rows"]],["23"])
        self.assertNotIn(PHOTO,str(result))
        key=result["rows"][0]["cover"]
        self.assertTrue(self.b.cover(key,{"demo_feed"})["image"].endswith(PHOTO))
        with self.assertRaisesRegex(Unavailable,"expired"):
            self.b.cover(key,{"other"})
        with self.assertRaisesRegex(Unavailable,"expired"):
            await self.gw.fallback(self.req,{"channel":"demo_feed","title":"News"},None)

    async def test_web_paging_uses_unfiltered_cursor_and_authorized_cover_batches(self):
        self.connect()
        ws = await self.socket()
        await ws.send_json(self.hello())
        await ws.receive_json(timeout=2)

        async def read(before, rows, more):
            work = asyncio.create_task(self.b.history("demo_feed","News","Episode",before))
            request = await ws.receive_json(timeout=2)
            self.assertEqual(request["before"],before)
            self.assertEqual(request["limit"],40)
            self.assertNotIn("Episode",str(request))
            await ws.send_json({**request,"type":"result","rows":rows,"more":more,"next":"900","avatar":PHOTO})
            return await asyncio.wait_for(work,2)

        a = await read(0, [row(str(i),"Episode" if i % 2 == 0 else "Note") for i in range(80,40,-1)], True)
        self.assertEqual((len(a["rows"]),a["more"],a["next"]), (20,True,"41"))
        self.assertTrue(a["avatar"].endswith(PHOTO))
        b = await read(41, [row("40"),row("39")],True)
        self.assertEqual((b["rows"],b["more"],b["next"]), ([],True,"39"))
        end = await read(39, [],False)
        self.assertEqual((end["rows"],end["more"],end["next"]), ([],False,""))
        with self.assertRaisesRegex(Unavailable,"web_structure"):
            await read(41,[row("41")],True)

        keys = [r["cover"] for r in a["rows"]]
        async def covers(batch):
            return (await self.gw.action(self.req,"web-covers",{"keys":batch},None))["images"]
        images = await covers(keys[:8])
        self.assertEqual(set(images),set(keys[:8]))
        self.assertTrue(all(value.endswith(PHOTO) for value in images.values()))
        for invalid in (keys[:9], ["bad"], None, [], [None]):
            with self.assertRaisesRegex(Unavailable,"invalid"):
                await covers(invalid)
        self.gw.identify.return_value = ("other",{"demo_feed"},None)
        with self.assertRaisesRegex(Unavailable,"admin"):
            await covers(keys[:1])
        self.gw.identify.return_value = (self.owner,set(),None)
        self.assertEqual(await covers(keys[:2]),{})

    async def test_disconnect_releases_requests_and_wrong_channel_fails(self):
        self.connect()
        ws=await self.socket()
        await ws.send_json(self.hello())
        await ws.receive_json(timeout=2)
        work=asyncio.create_task(self.b.history("demo_feed","News","",0))
        request=await ws.receive_json(timeout=2)
        await ws.send_json({**request,"type":"result","channel":"other","rows":[row()]})
        with self.assertRaisesRegex(Unavailable,"web_mismatch"):
            await asyncio.wait_for(work,2)
        second=asyncio.create_task(self.b.history("demo_feed","News","",0))
        await ws.receive_json(timeout=2)
        await ws.close()
        with self.assertRaisesRegex(Unavailable,"web_offline"):
            await asyncio.wait_for(second,2)
        self.assertFalse(self.b.jobs)
        with self.assertRaisesRegex(Unavailable,"web_offline"):
            await self.b.history("demo_feed","News","",0)

    async def test_bad_device_never_connects(self):
        self.connect()
        ws=await self.socket()
        await ws.send_json(self.hello(key=secrets.token_hex(32)))
        self.assertEqual((await ws.receive_json(timeout=2))["type"],"rejected")
        self.assertFalse(self.b.online)
