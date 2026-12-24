"""The login screen is private even before the user grants search access."""
import asyncio
import base64
import io
import json
import os
from pathlib import Path
import secrets
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock
from zipfile import ZipFile

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from multidict import CIMultiDict

from runtime import telegram_gateway as gateway, telegram_screen as screen, telegram_web as bridge
from runtime.telegram_reader import Unavailable


class DirectTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.var = Path(tmp.name).resolve()
        self.base = self.var / "run" / "telegram-web"
        for d in (self.base.parent,self.base,self.base/"socket"):
            d.mkdir(mode=0o700)
        self.local = secrets.token_hex(32)
        self.owner = "admin-a"
        self.binding = {"owner": self.owner, "fingerprint": bridge.digest(self.local)}
        (self.base/"owner.json").write_text(json.dumps(self.binding),encoding="utf8")
        (self.base/"owner.json").chmod(0o600)
        self.gw = gateway.TelegramGateway(self.var,18009)
        self.b,self.s = self.gw.browser,self.gw.screen
        self.gw.identify=AsyncMock(return_value=(self.owner,{"feed"},None))
        self.host = "127.0.0.1:8008"
        self.origin = "http://" + self.host
        self.headers = CIMultiDict({"Authorization":"Bearer test.e30.test",
            "Origin":self.origin,"X-CloudSaver-Action":"telegram"})
        self.req = SimpleNamespace(path=screen.STREAM,method="GET",headers=self.headers,
            host=self.host,remote="127.0.0.1",cookies={},query_string="")
        self.hello={"type":"hello","device":self.local,"local":True}
        self.b.ws=SimpleNamespace(closed=False,close=AsyncMock())
        self.addAsyncCleanup(self.b.close)

    async def action(self,name,**args):
        return await self.gw.action(self.req,name,args,None)

    async def open(self):
        self.b.report("login")
        response=await self.action("web-screen",op="open")
        cookie=response.cookies[screen.COOKIE]
        self.assertTrue(cookie["httponly"])
        self.assertEqual(cookie["samesite"],"Strict")
        self.assertEqual(cookie["path"],gateway.PREFIX)
        self.assertNotIn(cookie.value,response.text)
        self.req.cookies={screen.COOKIE:cookie.value}
        return self.s.grant

    async def test_direct_is_not_consent_and_cannot_be_claimed(self):
        self.b.authenticate(self.hello)
        self.assertFalse(self.b.owner)
        self.assertEqual((await self.action("status"))["state"],"web_available")
        for args in ({"device":secrets.token_hex(32)},{"local":False},{"device":None}):
            with self.assertRaises(Unavailable):
                self.b.authenticate({**self.hello,**args})
        with self.assertRaises(Unavailable):
            self.b.pair("admin-b")
        with self.assertRaisesRegex(Unavailable,"consent"):
            await self.action("web-direct")
        with self.assertRaisesRegex(Unavailable,"web_login"):
            await self.action("web-direct",consent=True)
        self.b.report("authorized")
        with self.assertRaises(Unavailable):
            await self.b.history("feed","Title","",0)
        self.gw.identify.return_value=("admin-b",{"feed"},None)
        self.assertNotIn("direct",await self.action("status"))
        for action,body in (("web-direct",{"consent":True}),("web-screen",{"op":"open"})):
            with self.assertRaisesRegex(Unavailable,"admin"):
                await self.action(action,**body)
        self.gw.identify.return_value=(self.owner,{"feed"},None)
        result=await self.action("web-direct",consent=True)
        self.assertTrue(result["direct"])
        self.assertEqual(result["state"],"web")
        self.assertEqual(json.loads(self.b.path.read_text()),self.binding)
        restored=bridge.WebBrowser(self.var)
        restored.authenticate(self.hello)
        self.assertTrue(restored.direct(self.owner))
        await self.action("web-unlink")
        self.assertFalse(self.b.owner)
        self.assertFalse(self.b.path.exists())
        self.assertTrue((self.base/"owner.json").exists())

    async def test_view_requires_current_admin_and_protected_origin(self):
        self.b.report("login")
        self.headers["Origin"]="https://another.invalid"
        for action in ("web-screen","web-direct"):
            with self.assertRaisesRegex(Unavailable,"secure"):
                await self.action(action,op="open",consent=True)
        self.headers["Origin"]=self.origin
        self.gw.account.settings={"owner":self.owner}
        with self.assertRaisesRegex(Unavailable,"busy"):
            await self.action("web-screen",op="open")
        self.gw.account.settings=None
        self.assertEqual((await self.gw.handle(self.req,None)).status,403)
        grant=await self.open()
        self.assertTrue(self.s.matches(self.req,grant))
        for change in ({"cookies":{}},{"remote":"127.0.0.2"},{"host":"localhost"},
                       {"headers":CIMultiDict({"Sec-Fetch-Site":"cross-site"})},
                       {"headers":CIMultiDict({"Origin":"https://another.invalid"})}):
            self.assertFalse(self.s.matches(SimpleNamespace(**{**vars(self.req),**change}),grant))
        self.gw.identify.side_effect=Unavailable("admin")
        with self.assertRaisesRegex(Unavailable,"admin"):
            await self.action("web-screen",op="renew")
        grant.until=0
        self.assertFalse(self.s.active(grant))
        self.assertNotIn("Bearer",repr(grant))

    async def test_disconnect_cancels_private_results_but_allows_revocation(self):
        self.b.report("authorized")
        await self.action("web-direct",consent=True)
        self.b.covers["old"]=(float("inf"),"feed","example")
        self.b.last_read=50
        previous=self.b.generation
        self.b._drop()
        self.assertGreater(self.b.generation,previous)
        self.assertFalse(self.b.last_read)
        with self.assertRaisesRegex(Unavailable,"expired"):
            await self.action("cover",key="old")
        await self.action("web-unlink")
        self.assertFalse(self.b.owner)

    async def test_state_transitions_close_view_and_discard_old_frames(self):
        for stage in ("loading","authorized","password"):
            grant=await self.open()
            self.assertTrue(self.s.active(grant))
            self.b.report(stage)
            self.assertFalse(self.s.active(grant))
            self.b.report("login")
            self.assertFalse(self.s.active(grant))
        grant=await self.open()
        self.b.seen-=5
        self.assertFalse(self.s.active(grant))
        self.b.report("login")
        self.assertFalse(self.s.active(grant))
        grant=await self.open()
        await self.action("web-screen",op="close")
        self.assertFalse(self.s.active(grant))
        grant=await self.open()
        self.b._drop()
        self.assertFalse(self.s.active(grant))

    async def test_request_allowlist_and_cookies(self):
        await self.open()
        for path in ("api/upload","api/file-dialog","../","assets/users.js","api/turn","manifest.json"):
            self.req.path=gateway.PREFIX+"screen/"+path
            self.assertEqual((await self.s.handle(self.req)).status,403)
        self.req.path=screen.STREAM
        self.req.query_string="role=admin"
        self.assertEqual((await self.gw.handle(self.req,None)).status,403)
        self.req.query_string=""
        self.req.method="POST"
        self.assertEqual((await self.gw.handle(self.req,None)).status,403)
        self.req.method="GET"
        self.assertEqual((await self.gw.handle(self.req,None)).status,403)

    async def interactive(self):
        self.b.report("login","qr")
        response=await self.action("web-screen",op="interact")
        self.assertEqual(int(response.cookies[screen.COOKIE]["max-age"]),300)
        self.req.cookies={screen.COOKIE:response.cookies[screen.COOKIE].value}
        return self.s.grant

    async def test_interactive_lease_rechecks_consent_origin_and_login(self):
        await self.open()
        with self.assertRaisesRegex(Unavailable,"web_upgrade"):
            await self.action("web-screen",op="interact")
        grant=await self.interactive()
        self.assertTrue(grant.interactive)
        self.assertTrue(self.s.active(grant))
        self.headers["Origin"]="https://elsewhere.invalid"
        with self.assertRaisesRegex(Unavailable,"secure"):
            await self.action("web-screen",op="interact")
        self.headers["Origin"]=self.origin
        for mode in ("entry","password","qr"):
            self.b.report("login",mode)
            response=await self.action("web-screen",op="renew")
            self.assertEqual(json.loads(response.text)["mode"],mode)
            self.assertTrue(self.s.active(grant))
            self.assertFalse(self.b.owner)
        self.b.report("authorized")
        self.assertFalse(self.s.active(grant))
        self.assertEqual(json.loads((await self.action("web-screen",op="interact")).text),
                         {"login":"authorized"})
        self.assertFalse(self.b.owner)
        self.b.report("login","qr")
        self.assertFalse(self.s.active(grant))
        await self.action("web-screen",op="open")
        legacy=self.s.grant
        self.b.report("login","entry")
        self.assertFalse(self.s.active(legacy))
        with self.assertRaisesRegex(Unavailable,"expired"):
            await self.action("web-screen",op="open")

    async def test_sealed_input_tunnel_never_forwards_browser_commands(self):
        await self.interactive()
        key=secrets.token_hex(32)
        meta={"key":key,"rect":[0,90,800,690]}
        sent=[]
        async def ack(message):
            sent.append(message)
            if message["type"]=="login-open":
                self.b.control[1].set_result(meta)
        self.b.ws.send_json=ack
        ticket=secrets.token_urlsafe(24)
        self.assertEqual(await self.b.start_control(ticket),meta)
        packet=secrets.token_bytes(200)
        for bad in (b"START_VIDEO",b"m,100,200",packet[:-1],packet+b"0","x"*200):
            with self.assertRaisesRegex(Unavailable,"expired"):
                await self.b.forward_control(ticket,bad)
        with self.assertRaisesRegex(Unavailable,"expired"):
            await self.b.forward_control(ticket+"X",packet)
        await self.b.forward_control(ticket,packet)
        self.assertEqual(len(sent),2)
        self.assertEqual(sent[-1],{"type":"login-input","ticket":ticket,
                                   "box":base64.b64encode(packet).decode("ascii")})
        self.b.report("authorized")
        with self.assertRaisesRegex(Unavailable,"expired"):
            await self.b.forward_control(ticket,packet)
        await self.b.stop_control(ticket)
        self.assertEqual(sent[-1],{"type":"login-close","ticket":ticket})
        self.assertIsNone(self.b.control)
        self.assertFalse(self.b.path.exists())

    async def test_frame_checks_are_single_use_and_bound_to_tab_and_grant(self):
        await self.interactive()
        ticket=secrets.token_urlsafe(24)
        requests=asyncio.Queue()
        async def relay(message):
            if message["type"]=="login-open":
                self.b.control[1].set_result({"key":"d"*64,"rect":[0,90,800,690],"frameCheck":True})
            elif message["type"]=="login-check":
                requests.put_nowait(message)
        self.b.ws.send_json=relay
        self.assertTrue((await self.b.start_control(ticket))["frameCheck"])
        async def check():
            task=asyncio.create_task(self.b.confirm_frame(ticket))
            msg=await asyncio.wait_for(requests.get(),timeout=1)
            self.assertEqual(msg["ticket"],ticket)
            self.assertEqual(len(msg["frame"]),24)
            return task,msg
        task,first=await check()
        self.b.frame_checked({**first,"mode":"entry","ticket":"other"})
        self.b.frame_checked({**first,"mode":"entry","frame":"old"})
        self.b.frame_checked({**first,"mode":"authorized"})
        self.assertFalse(self.b.frame_waiter[2].done())
        with self.assertRaisesRegex(Unavailable,"expired"):
            await self.b.confirm_frame(ticket)
        self.b.frame_checked({**first,"mode":"entry"})
        self.assertEqual(await task,"entry")
        self.assertIsNone(self.b.frame_waiter)
        task,second=await check()
        self.assertNotEqual(first,second)
        self.b.frame_checked({**first,"mode":"entry"})
        self.assertFalse(self.b.frame_waiter[2].done())
        self.b.report("authorized")
        self.b.frame_checked({**second,"mode":"entry"})
        with self.assertRaisesRegex(Unavailable,"expired"):
            await task
        self.assertIsNone(self.b.frame_waiter)
        self.b.report("login","qr")
        task,_=await check()
        self.b._drop()
        with self.assertRaisesRegex(Unavailable,"expired"):
            await task

    async def test_invalid_surface_or_lost_device_rejects_input(self):
        await self.interactive()
        for rect in ([0,0,801,700],[0,85,800,700],[-2,0,800,700],[True,0,799,680],None):
            async def ack(message):
                if message["type"]=="login-open":
                    self.b.control[1].set_result({"rect":rect,"key":"a"*64})
            self.b.ws.send_json=ack
            with self.assertRaisesRegex(Unavailable,"web_structure"):
                await self.b.start_control("fixture")
            await self.b.stop_control("fixture")
        async def drop(_):
            self.b._drop()
        self.b.ws.send_json=drop
        with self.assertRaisesRegex(Unavailable,"web_login"):
            await self.b.start_control("fixture")
        self.assertIsNone(self.b.control)
        self.assertFalse(self.s.active(self.s.grant))

    async def test_bundle_does_not_include_provisioning_material(self):
        with ZipFile(io.BytesIO(bridge.browser_zip())) as bundle:
            self.assertIn("setup_local.py",bundle.namelist())
            self.assertFalse({"extension/device.local.json","viewer",".env"} & set(bundle.namelist()))
            override=bundle.read("compose.local.yaml").decode()
            self.assertNotIn("docker.sock",override)
            self.assertIn("/socket:/run/cloudsaver-login",override)
            self.assertIn("SELKIES_BASIC_AUTH_VIEWONLY_PASSWORD",override)
            self.assertIn('SELKIES_ENCODER: "jpeg"',override)
            self.assertEqual(bundle.read("compose.yaml").count(b"CS_WEB_REV"),2)
            self.assertIn("hostname: cloudsaver-web",bundle.read("compose.yaml").decode())

    @unittest.skipUnless(os.name=="posix","UNIX sockets required")
    async def test_real_viewer_bridge_and_transition(self):
        await self.viewer_bridge(False)

    @unittest.skipUnless(os.name=="posix","UNIX sockets required")
    async def test_real_interactive_view_drops_on_transition_and_keeps_desktop_read_only(self):
        await self.viewer_bridge(True)

    @unittest.skipUnless(os.name=="posix","UNIX sockets required")
    async def test_current_extension_confirms_after_receipt_and_discards_transition(self):
        await self.viewer_bridge(True,fast=True)

    async def viewer_bridge(self,interactive,fast=False):
        viewer=secrets.token_hex(32)
        (self.base/"viewer").write_text(viewer,encoding="ascii")
        (self.base/"viewer").chmod(0o600)
        stripe=b"\x03\x00\x00\x01\x00\x00\xff\xd8\xfftest\xff\xd9"
        started=asyncio.Event()
        allow=asyncio.Event()
        responses=[]
        async def origin(request):
            self.assertEqual(request.headers["Authorization"],aiohttp.BasicAuth("cloudsaver",viewer).encode())
            self.assertNotIn("Cookie",request.headers)
            self.assertEqual(request.path,"/api/websockets")
            self.assertEqual(request.query["role"],"viewer")
            upstream=web.WebSocketResponse()
            await upstream.prepare(request)
            self.assertEqual(await upstream.receive_str(timeout=2),"START_VIDEO")
            await upstream.send_str("not for display")
            await upstream.send_bytes(b"not a display stripe")
            await upstream.send_bytes(stripe)
            started.set()
            await allow.wait()
            await upstream.send_bytes(stripe)
            async for msg in upstream:
                responses.append(msg.data)
            return upstream
        app=web.Application()
        app.router.add_get("/{any:.*}",origin)
        runner=web.AppRunner(app,access_log=None)
        await runner.setup()
        self.addAsyncCleanup(runner.cleanup)
        site=web.UnixSite(runner,str(self.base/"socket"/"desktop.sock"))
        await site.start()
        local=web.Application()
        local.router.add_get("/{any:.*}",self.s.handle)
        c=TestClient(TestServer(local))
        await c.start_server()
        self.addAsyncCleanup(c.close)
        self.req.host=c.make_url("/").raw_authority
        self.headers["Origin"]="http://"+self.req.host
        meta={"key":"b"*64,"rect":[0,90,800,690]}
        if fast:
            meta["frameCheck"]=True
        checks=asyncio.Queue()
        sent=asyncio.Event()
        packet=secrets.token_bytes(200)
        async def relay(message):
            if message["type"] == "login-open":
                self.b.control[1].set_result(meta)
            if message["type"] == "login-input":
                self.assertEqual(base64.b64decode(message["box"]),packet)
                sent.set()
            if message["type"] == "login-check":
                checks.put_nowait(message)
        self.b.ws.send_json=relay
        grant=await self.interactive() if interactive else await self.open()
        headers={"Cookie":screen.COOKIE+"="+self.req.cookies[screen.COOKIE],"Origin":grant.origin}
        async with c.ws_connect(screen.STREAM,headers=headers) as ws:
            await asyncio.wait_for(started.wait(),timeout=2)
            if interactive:
                self.assertEqual(await ws.receive_json(timeout=2),meta)
            if fast:
                challenge=await asyncio.wait_for(checks.get(),timeout=1)
                self.b.frame_checked({**challenge,"mode":"entry"})
                self.assertEqual(await ws.receive_json(timeout=2),{"mode":"entry"})
            else:
                await asyncio.sleep(.5)
                self.b.report("login","entry" if interactive else "")
            self.assertEqual(await ws.receive_bytes(timeout=2),stripe)
            if interactive:
                await ws.send_bytes(packet)
                await asyncio.wait_for(sent.wait(),timeout=2)
            allow.set()
            if fast:
                next_check=await asyncio.wait_for(checks.get(),timeout=1)
                self.assertNotEqual(next_check,challenge)
                self.b.frame_checked({**challenge,"mode":"entry"})
                self.assertFalse(self.b.frame_waiter[2].done())
            else:
                await asyncio.sleep(.1)
            self.b.report("authorized")
            if fast:
                self.b.frame_checked({**next_check,"mode":"entry"})
            self.assertNotEqual((await ws.receive(timeout=3)).type,web.WSMsgType.BINARY)
        self.assertFalse(self.s.active(grant))
        self.assertEqual(responses,[])
