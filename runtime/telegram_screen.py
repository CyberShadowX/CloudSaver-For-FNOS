"""Short-lived, login-only window for the dedicated NAS browser.

No access to Docker, no configurable proxy destination, no Telegram protocol.
Only the signed-in administrator can renew the window. No bearer, Telegram page
data, remote desktop credentials or stream contents are stored in the grant.
The desktop remains read-only. Encrypted input goes to the separate extension.
"""
from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass
from hashlib import sha256
import os
import re
import secrets
import stat
import time

import aiohttp
from aiohttp import web, WSMsgType

if __package__:
    from .telegram_reader import Unavailable
    from .telegram_web import private_file
else:
    from telegram_reader import Unavailable
    from telegram_web import private_file

STREAM = "/_CloudSaver/telegram/screen/api/websockets"
COOKIE = "cs_login_view"
SAFE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin"}


@dataclass(repr=False)
class Grant:
    digest: bytes
    owner: str
    origin: str
    remote: str
    epoch: int
    until: float
    expires: float
    interactive: bool = False
    playing: bool = False


async def no_redirect(_session, _context, params):
    params.response.close()
    raise OSError("Unexpected viewer redirect")


class LoginScreen:
    def __init__(self, browser):
        self.browser = browser
        self.grant = None

    def active(self, grant):
        return bool(grant and grant is self.grant and time.monotonic() < min(grant.until, grant.expires)
                    and self.browser.screen_epoch == grant.epoch and self.browser.direct(grant.owner)
                    and self.browser.login == "login"
                    and (grant.interactive or self.browser.login_mode in ("", "qr")))

    def matches(self, request, grant):
        raw = request.cookies.get(COOKIE, "")
        origin = request.headers.getall("Origin", [])
        return (self.active(grant) and request.remote == grant.remote and
                grant.origin in ("https://" + request.host, "http://" + request.host) and
                (not origin or origin == [grant.origin]) and
                request.headers.get("Sec-Fetch-Site", "same-origin") == "same-origin" and
                len(raw) == 43 and secrets.compare_digest(sha256(raw.encode()).digest(), grant.digest))

    def control(self, request, owner, operation):
        # The gateway verifies the existing administrator, Origin and bearer
        # again for every renewal. Abandoning the dialog revokes the stream.
        if not self.browser.direct(owner):
            raise Unavailable("admin")
        grant, now = self.grant, time.monotonic()
        if operation == "close":
            if grant and owner == grant.owner and self.matches(request, grant):
                self.grant = None
            response = web.json_response({"closed": True}, headers=SAFE)
            response.del_cookie(COOKIE, path="/_CloudSaver/telegram/")
            return response
        if self.browser.login != "login":
            return web.json_response({"login": self.browser.login}, headers=SAFE)
        if operation == "renew":
            if not self.matches(request, grant) or grant.owner != owner:
                raise Unavailable("expired")
            grant.until = now + 7
            return web.json_response({"login": "login", "playing": grant.playing,
                                      "mode": self.browser.login_mode}, headers=SAFE)
        if operation not in ("open", "interact"):
            raise Unavailable("invalid")
        interactive = operation == "interact"
        if interactive and not self.browser.login_mode:
            raise Unavailable("web_upgrade")
        if not interactive and self.browser.login_mode not in ("", "qr"):
            raise Unavailable("expired")
        raw = secrets.token_urlsafe(32)
        origin = request.headers["Origin"]
        if origin not in ("http://" + request.host, "https://" + request.host):
            raise Unavailable("secure")
        lifetime = 300 if interactive else 180
        self.grant = Grant(sha256(raw.encode()).digest(), owner, origin, request.remote,
                           self.browser.screen_epoch, now + 9, now + lifetime, interactive)
        response = web.json_response({"login": "login", "mode": self.browser.login_mode}, headers=SAFE)
        response.set_cookie(COOKIE, raw, path="/_CloudSaver/telegram/", max_age=lifetime,
                            secure=origin.startswith("https:"), httponly=True, samesite="Strict")
        return response

    def client(self):
        root = self.browser.local
        directory = root / "socket"
        path = directory / "desktop.sock"
        folder, sock = directory.lstat(), path.lstat()
        if (not stat.S_ISDIR(folder.st_mode) or not stat.S_ISSOCK(sock.st_mode) or
                folder.st_mode & 0o077 or folder.st_uid != os.geteuid() or sock.st_uid != os.geteuid()):
            raise OSError("Invalid viewer socket")
        viewer = private_file(root, "viewer")
        if not re.fullmatch("[a-f0-9]{64}", viewer):
            raise OSError("Invalid viewer")
        trace = aiohttp.TraceConfig()
        trace.on_request_redirect.append(no_redirect)
        return aiohttp.ClientSession(connector=aiohttp.UnixConnector(path=str(path)),
            auth=aiohttp.BasicAuth("cloudsaver", viewer), timeout=aiohttp.ClientTimeout(total=7),
            cookie_jar=aiohttp.DummyCookieJar(), trust_env=False, trace_configs=[trace],
            headers={"Origin": "http://localhost", "Accept-Encoding": "identity"})

    async def handle(self, request):
        grant = self.grant
        if (request.method != "GET" or request.path != STREAM or request.query_string or
                not self.matches(request, grant) or request.headers.get("Origin") != grant.origin or
                grant.playing or not web.WebSocketResponse().can_prepare(request).ok):
            return web.Response(status=403, headers=SAFE)
        grant.playing = True
        ticket = secrets.token_urlsafe(24) if grant.interactive else ""
        try:
            channel = await self.browser.start_control(ticket) if ticket else None
            if not self.active(grant):
                return web.Response(status=403, headers=SAFE)
            async with self.client() as client:
                return await self.stream(request, client, grant, ticket, channel)
        except (aiohttp.ClientError, OSError, ValueError, TimeoutError, RuntimeError, Unavailable):
            return web.Response(status=502, headers=SAFE)
        finally:
            if ticket:
                await self.browser.stop_control(ticket)
            grant.playing = False

    async def stream(self, request, client, grant, ticket, channel):
        # The upstream authenticates with a separate viewer-only password.
        # Nobody with the CloudSaver bearer gets desktop input or file access.
        async with client.ws_connect("ws://localhost/api/websockets?role=viewer",
                                     compress=0, max_msg_size=4_000_000) as source:
            if not self.active(grant):
                return web.Response(status=403, headers=SAFE)
            await source.send_str("START_VIDEO")
            page = web.WebSocketResponse(compress=False, max_msg_size=512)
            await page.prepare(request)
            if channel:
                await page.send_json(channel)

            frames = asyncio.Queue(maxsize=384)
            queued = 0

            async def buffer():
                nonlocal queued
                async for msg in source:
                    if not self.active(grant) or msg.type not in (WSMsgType.TEXT, WSMsgType.BINARY):
                        break
                    if msg.type == WSMsgType.TEXT:
                        if msg.data == "MODE websockets":
                            await source.send_str("START_VIDEO")
                        continue
                    # Only display stripes. No session metadata, audio,
                    # clipboard, commands, filenames or desktop control.
                    if (len(msg.data) < 12 or msg.data[0] != 3 or
                            msg.data[6:9] != b"\xff\xd8\xff" or not msg.data.endswith(b"\xff\xd9") or
                            int.from_bytes(msg.data[4:6], "big") >= 780):
                        continue
                    queued += len(msg.data)
                    if queued > 12_000_000 or frames.full():
                        break
                    frames.put_nowait((time.monotonic(), msg))

            async def verified_frames():
                nonlocal queued
                current = bool(ticket and channel and channel.get("frameCheck") is True)
                last_mode = None
                while self.active(grant):
                    arrival, msg = await frames.get()
                    batch = [msg]
                    if current:
                        # A frame is split into JPEG stripes. Coalesce only
                        # stripes already received before the one-use check.
                        await asyncio.sleep(.008)
                        if not self.active(grant):
                            return
                        while not frames.empty():
                            batch.append(frames.get_nowait()[1])
                        mode = await self.browser.confirm_frame(ticket)
                        if mode != last_mode and self.active(grant):
                            await page.send_json({"mode": mode})
                            last_mode = mode
                    else:
                        # Older extensions only report the stage periodically.
                        while self.active(grant) and self.browser.seen < arrival + .38:
                            await asyncio.sleep(.05)
                    for stripe in batch:
                        if not self.active(grant):
                            return
                        queued -= len(stripe.data)
                        await page.send_bytes(stripe.data)

            async def inputs():
                # No user packet reaches the desktop socket. Forward only
                # sealed events back to this same authorized WebK window.
                budget, last = 40.0, time.monotonic()
                async for msg in page:
                    now = time.monotonic()
                    budget, last = min(40., budget + (now - last)*30) - 1, now
                    if (not ticket or not self.active(grant) or budget < 0 or
                            msg.type != WSMsgType.BINARY or len(msg.data) != 200):
                        break
                    await self.browser.forward_control(ticket, msg.data)

            async def deadline():
                while self.active(grant):
                    await asyncio.sleep(0.15)

            tasks = [asyncio.create_task(fn) for fn in (buffer(), verified_frames(), inputs(), deadline())]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                with suppress(OSError, RuntimeError, TimeoutError):
                    await page.close()
            return page
