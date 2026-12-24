"""Browser management and request-scoped fallback for CloudSaver's own search."""
from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
from ipaddress import ip_address, ip_network
import json
import re
import secrets
import sqlite3
from urllib.parse import urlsplit

import aiohttp
from aiohttp import web

if __package__:
    from .telegram_account import TelegramAccount
    from .telegram_reader import Unavailable
    from .telegram_web import WebBrowser, browser_zip
    from .telegram_screen import LoginScreen, STREAM as SCREEN
else:
    from telegram_account import TelegramAccount
    from telegram_reader import Unavailable
    from telegram_web import WebBrowser, browser_zip
    from telegram_screen import LoginScreen, STREAM as SCREEN


PREFIX = "/_CloudSaver/telegram/"
HEADER = "X-CloudSaver-Search"
NOCACHE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
USERNAME = re.compile(r"[a-zA-Z0-9_]{1,32}")
TOKEN = re.compile(r"Bearer [A-Za-z0-9_-]+\.([A-Za-z0-9_-]{1,4096})\.[A-Za-z0-9_-]+")
CGNAT = ip_network("100.64.0.0/10")


def protected_origin(request):
    """Accept HTTPS, loopback and direct tailnet addresses for the QR handshake."""
    try:
        origin = urlsplit(request.headers.get("Origin", ""))
        if origin.netloc.lower() != request.host.lower() or origin.username or origin.password:
            return False
        if origin.scheme == "https":
            return True
        if origin.scheme != "http":
            return False
        peer = ip_address(request.remote)
        if origin.hostname in ("127.0.0.1", "localhost", "::1"):
            return peer.is_loopback
        return peer in CGNAT and ip_address(origin.hostname) in CGNAT
    except (TypeError, ValueError):
        return False


def current_admin(db, user_id):
    """Check the current account and proxy in read-only mode; never select passwords or cookies."""
    if db.is_symlink() or db.parent.is_symlink() or not db.is_file():
        raise Unavailable("admin")
    conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)
    try:
        user = conn.execute("SELECT 1 FROM users WHERE userId=? AND role=1 AND status='active' "
                            "AND deletedAt IS NULL AND disabledAt IS NULL", (user_id,)).fetchone()
        if not user:
            raise Unavailable("admin")
        channels = conn.execute("SELECT channelId FROM search_channels WHERE isEnabled=1").fetchall()
        enabled = {name.lower() for (name,) in channels if isinstance(name, str) and USERNAME.fullmatch(name)}
        proxy = conn.execute("SELECT isProxyEnabled,proxyType,httpProxyHost,httpProxyPort "
                             "FROM global_settings ORDER BY id LIMIT 1").fetchone()
    finally:
        conn.close()
    if not proxy or not proxy[0]:
        return enabled, None
    kind = str(proxy[1]).lower()
    if kind not in ("socks5", "socks4", "http") or not proxy[2] or not str(proxy[3]).isdigit() or not 0 < int(proxy[3]) < 65536:
        return enabled, False
    return enabled, (kind, str(proxy[2]), int(proxy[3]))


@dataclass(repr=False)
class Search:
    auth: str
    keyword: str
    before: int
    generation: int
    web_generation: int = 0
    seen: set = field(default_factory=set)


class TelegramGateway:
    def __init__(self, var, backend_port):
        self.db = var / "data" / "database.sqlite"
        self.backend = f"http://127.0.0.1:{backend_port}/search/channels?keyword="
        self.account = TelegramAccount(var)
        self.browser = WebBrowser(var)
        self.screen = LoginScreen(self.browser)
        self.pending = {}
        self.slots = asyncio.Semaphore(2)

    async def identify(self, session, token):
        match = TOKEN.fullmatch(token)
        if not match:
            raise Unavailable("admin")
        # Only interpret claims after the original application has authenticated
        # this exact bearer. No cookies, other headers, or redirects are accepted.
        async with session.get(self.backend, headers={"Authorization": token},
                               timeout=aiohttp.ClientTimeout(total=5), allow_redirects=False) as reply:
            if reply.status != 200:
                raise Unavailable("admin")
            plan = await reply.json(content_type=None)
            if plan.get("success") is not True or plan.get("code") != 0:
                raise Unavailable("admin")
        claims = json.loads(base64.urlsafe_b64decode(match[1] + "==="))
        owner = claims.get("userId")
        if claims.get("role") != 1 or not isinstance(owner, str) or not owner or len(owner) > 100:
            raise Unavailable("admin")
        allowed, proxy = await asyncio.to_thread(current_admin, self.db, owner)
        return owner, allowed, proxy

    def begin(self, request, headers):
        headers.popall(HEADER, None)
        token = headers.get("Authorization", "")
        if (request.method != "GET" or request.path != "/api/search" or
                not (self.account.settings or self.browser.owner) or
                not TOKEN.fullmatch(token) or len(headers.getall("Authorization", [])) != 1):
            return None
        keyword = request.query.get("keyword", "")
        cursor = request.query.get("lastMessageId") or "0"
        if len(keyword) > 200 or not re.fullmatch(r"[0-9]{1,10}", cursor) or int(cursor) > 2147483647:
            return None
        key = secrets.token_urlsafe(32)
        self.pending[key] = Search(token, keyword, int(cursor), self.account.generation, self.browser.generation)
        headers[HEADER] = key
        return key

    async def fallback(self, request, body, session):
        # The frontend never receives this single-search capability. The Node
        # adapter consumes it only after matching an actual Telegram profile.
        key = request.headers.get(HEADER, "")
        task = self.pending.get(key)
        channel = body.get("channel")
        if (request.remote != "127.0.0.1" or not task or task.generation != self.account.generation or
                task.web_generation != self.browser.generation or
                not isinstance(channel, str) or not USERNAME.fullmatch(channel)):
            raise Unavailable("admin")
        channel = channel.lower()
        if channel in task.seen:
            raise Unavailable("expired")
        task.seen.add(channel)
        owner, enabled, proxy = await self.identify(session, task.auth)
        if (channel not in enabled or self.pending.get(key) is not task or
                task.web_generation != self.browser.generation or task.generation != self.account.generation):
            raise Unavailable("admin")
        if self.browser.owner:
            if self.browser.owner != owner:
                raise Unavailable("admin")
            result = await self.browser.history(channel, body.get("title"), task.keyword, task.before)
            # A tab can take several seconds to load. Re-check the account and
            # channel after that wait, before returning any private content.
            current, active, _ = await self.identify(session, task.auth)
            if (self.pending.get(key) is not task or task.web_generation != self.browser.generation or
                    current != owner or self.browser.owner != current or channel not in active):
                raise Unavailable("admin")
            return result
        if not self.account.settings or self.account.settings["owner"] != owner:
            raise Unavailable("admin")
        if proxy is False:
            raise Unavailable("proxy")
        async with self.slots:
            if self.pending.get(key) is not task or task.generation != self.account.generation:
                raise Unavailable("expired")
            return await self.account.use(owner, proxy, self.account.reader.history,
                                          channel, task.keyword, task.before)

    async def action(self, request, name, body, session):
        if name == "fallback":
            return await self.fallback(request, body, session)
        if (request.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin" or
                len(request.headers.getall("Authorization", [])) != 1 or
                request.headers.get("X-CloudSaver-Action") != "telegram"):
            raise Unavailable("admin")
        if name in {"start", "password", "poll", "cancel", "logout", "web-pair",
                    "web-cancel", "web-unlink", "web-screen", "web-direct"} and not protected_origin(request):
            raise Unavailable("secure")
        owner, enabled, proxy = await self.identify(session, request.headers.get("Authorization", ""))
        key = body.get("key", "")
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{0,64}", key):
            raise Unavailable("expired")
        account = self.account
        if name == "status":
            state = self.browser.status(owner) or account.status(owner)
            if state["state"] == "idle" and self.browser.direct(owner):
                state = {"state": "web_available", "direct": True,
                         "online": self.browser.online, "login": self.browser.login}
            return {**state, "canManage": protected_origin(request)}
        if name in {"web-direct", "web-screen"}:
            if account.status(owner)["state"] != "idle" or account.lock.locked():
                raise Unavailable("busy")
            if name == "web-screen":
                return self.screen.control(request, owner, body.get("op"))
            if body.get("consent") is not True:
                raise Unavailable("consent")
            return self.browser.enable(owner)
        if name == "web-pair":
            if body.get("consent") is not True:
                raise Unavailable("consent")
            if account.status(owner)["state"] != "idle" or account.lock.locked():
                raise Unavailable("busy")
            return self.browser.pair(owner)
        if name == "web-cancel":
            return self.browser.cancel(owner, body.get("code"))
        if name == "web-unlink":
            result = await self.browser.unlink(owner)
            self.screen.grant = None
            return result
        if self.browser.owner or self.browser.pairing:
            if name == "web-covers" and self.browser.owner == owner:
                # Check the same administrator and enabled-channel set as for
                # single covers, amortizing authentication over one small batch.
                keys = body.get("keys")
                if (not isinstance(keys, list) or not 1 <= len(keys) <= 8 or
                        any(not isinstance(k, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{32}", k) for k in keys)):
                    raise Unavailable("invalid")
                images = {}
                for ticket in set(keys):
                    try:
                        images[ticket] = self.browser.cover(ticket, enabled)["image"]
                    except Unavailable:
                        continue
                return {"images": images}
            if name == "cover" and self.browser.owner == owner:
                return self.browser.cover(key, enabled)
            raise Unavailable("busy" if name == "start" else "admin")
        if name == "poll":
            return account.status(owner, key)
        if name == "cancel":
            return await account.answer(owner, key)
        if name == "password":
            return await account.answer(owner, key, body.get("password", ""))
        if name == "logout":
            return await account.logout(owner, proxy)
        if proxy is False:
            raise Unavailable("proxy")
        if name == "start":
            if body.get("consent") is not True:
                raise Unavailable("consent")
            self.screen.grant = None
            return await account.start(owner, body, proxy)
        if name in ("cover", "sponsored", "view", "click"):
            if not account.settings or account.settings["owner"] != owner:
                raise Unavailable("admin")
            kind = {"cover": "cover", "sponsored": "channel"}.get(name, "sponsor")
            account.reader.resolve(key, kind, enabled)
            if name in ("view", "click"):
                return await account.use(owner, proxy, account.reader.impression, key, enabled, name == "click")
            op = account.reader.cover if name == "cover" else account.reader.sponsored
            return await account.use(owner, proxy, op, key, enabled)
        raise Unavailable("invalid")

    async def handle(self, request, session):
        if request.path == SCREEN:
            return await self.screen.handle(request)
        if request.path == PREFIX + "browser-socket":
            return await self.browser.socket(request)
        if (request.path == PREFIX + "browser.zip" and request.method == "GET" and
                not request.query_string):
            return web.Response(body=browser_zip(), content_type="application/zip",
                                headers={**NOCACHE, "Content-Disposition":
                                         'attachment; filename="CloudSaver-Telegram-Web.zip"'})
        try:
            if (request.method != "POST" or request.content_type != "application/json" or request.query_string or
                    request.content_length is None or request.content_length > 4096 or
                    request.headers.get("Content-Encoding")):
                raise Unavailable("invalid")
            body = json.loads(await request.read())
            if not isinstance(body, dict):
                raise Unavailable("invalid")
            name = request.path.removeprefix(PREFIX)
            result = await self.action(request, name, body, session)
            if isinstance(result, web.StreamResponse):
                return result
            return web.json_response(result, headers=NOCACHE)
        except Unavailable as error:
            reason = str(error)
            status = 403 if reason in ("admin", "secure") else 400
        except Exception:
            reason, status = "unavailable", 503
        return web.json_response({"error": reason}, status=status, headers=NOCACHE)
