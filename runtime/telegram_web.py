"""A paired NAS browser answers only bounded, channel-specific search requests.

The extension persists its own device key. Only its digest and the CloudSaver
owner are saved here. No Telegram sign-in material is part of this protocol.
"""
from __future__ import annotations

import asyncio
import base64
from collections import OrderedDict
from contextlib import suppress
from datetime import datetime, timezone
import hashlib
from io import BytesIO
from ipaddress import ip_address, ip_network
import json
import os
from pathlib import Path
import re
import secrets
import stat
import time
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from aiohttp import web, WSMsgType

if __package__:
    from . import account
    from .telegram_reader import Unavailable
else:
    import account
    from telegram_reader import Unavailable


BUNDLE = ("compose.yaml", "compose.local.yaml", "setup_local.py", "README.md",
          "extension/manifest.json", "extension/worker.js", "extension/login.js",
          "extension/nacl-fast.min.js", "extension/TWEETNACL-LICENSE.txt",
          "extension/reader.js", "extension/connect.html", "extension/connect.css", "extension/connect.js")
BRIDGE_NETS = tuple(map(ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
ISSUES = {"web_login", "web_timeout", "web_mismatch", "web_empty", "protected", "web_busy",
          "web_structure", "web_offline"}
MAX_WIRE = 1_850_000
PAGE = 40
CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def browser_zip():
    root = Path(__file__).resolve().parents[1] / "web-companion"
    buf = BytesIO()
    with ZipFile(buf, "w", compression=ZIP_DEFLATED) as out:
        for name in BUNDLE:
            file = root / name
            if file.resolve(strict=True) != file or not file.is_file() or file.stat().st_size > 256_000:
                raise ValueError("Invalid browser service file")
            # The user extracting the archive need not be the container's PUID.
            # Only these public, immutable sources are included, never .env.
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            out.writestr(info, file.read_bytes(), compress_type=ZIP_DEFLATED)
    return buf.getvalue()


def bridge_origin(request):
    """The container reaches the host through its fixed Docker gateway alias."""
    try:
        peer = ip_address(request.remote)
        return (request.method == "GET" and not request.query_string and
                request.host.lower() == "cloudsaver.internal:8008" and
                (peer.is_loopback or any(peer in net for net in BRIDGE_NETS)) and
                len(request.headers.getall("Origin", [])) == 1 and
                re.fullmatch(r"chrome-extension://[a-p]{32}", request.headers["Origin"]) is not None and
                not any(k.lower().startswith(("forwarded", "x-forwarded-", "x-real-ip"))
                        for k in request.headers))
    except (KeyError, TypeError, ValueError):
        return False


def safe_links(items):
    if not isinstance(items, list) or len(items) > 50:
        raise Unavailable("web_structure")
    links = []
    for item in items:
        if not isinstance(item, list) or len(item) != 2 or not all(isinstance(v, str) for v in item):
            raise Unavailable("web_structure")
        label, url = item
        # The existing Node markup adapter independently enforces publicURL().
        if 0 < len(url) <= 2048 and url.startswith(("https://", "http://", "tg://resolve?")):
            links.append([label[:64], url])
    return links


def jpeg(value):
    if isinstance(value, str) and value.startswith("/9j/") and len(value) <= 65536:
        with suppress(ValueError):
            if base64.b64decode(value, validate=True).endswith(b"\xff\xd9"):
                return value
    return None


def decode_rows(raw, keyword, before):
    """Validate the extension response as untrusted input before giving it to Node."""
    if not isinstance(raw, list) or not 1 <= len(raw) <= PAGE:
        raise Unavailable("web_empty")
    rows, seen = [], set()
    needle = keyword.casefold().strip()
    for item in raw:
        if not isinstance(item, dict):
            raise Unavailable("web_structure")
        mid, body, stamp = (item.get(k) for k in ("id", "text", "timestamp"))
        if (not isinstance(mid, str) or not re.fullmatch(r"[1-9]\d{0,9}", mid, re.ASCII)
                or int(mid) > 2147483647 or mid in seen or not isinstance(body, str)
                or len(body) > 8192 or type(stamp) is not int or not 1_300_000_000 < stamp < 9_999_999_999):
            raise Unavailable("web_structure")
        seen.add(mid)
        buttons = safe_links(item.get("buttons", []))
        links = safe_links(item.get("urls", []))
        if (before and int(mid) >= before) or (needle and needle not in body.casefold() and
                not any(needle in label.casefold() for label, _ in buttons)):
            continue
        if not body and not (buttons or links):
            continue
        row = {"id": mid, "text": body, "urls": links, "buttons": buttons,
               "date": datetime.fromtimestamp(stamp, timezone.utc).isoformat()}
        image = jpeg(item.get("photo"))
        if image:
            row["photo"] = image
        rows.append(row)
    return sorted(rows, key=lambda r: int(r["id"]), reverse=True)


def digest(key):
    return hashlib.sha256(key.encode("ascii")).hexdigest()


def private_file(base, name):
    for folder in (base.parent, base):
        info = folder.lstat()
        if (not stat.S_ISDIR(info.st_mode) or os.name == "posix" and
                (info.st_uid != os.geteuid() or info.st_mode & 0o077)):
            raise ValueError("Unsafe directory")
    path = base / name
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 2048 or
            os.name == "posix" and (info.st_uid != os.geteuid() or info.st_mode & 0o077)):
        raise ValueError("Unsafe local registration")
    return path.read_text(encoding="utf8")


class WebBrowser:
    def __init__(self, var):
        self.var = var
        self.path = var / "private" / "telegram-web.json"
        self.owner = self.fingerprint = ""
        self.generation = 0
        self.pair_owner = self.pair_digest = ""
        self.deadline = self.failures = 0
        self.ws = None
        self.jobs = {}
        self.covers = OrderedDict()
        self.issue = ""
        self.last_read = 0
        self.local = var / "run" / "telegram-web"
        self.local_owner = self.local_fingerprint = ""
        self.stage, self.seen, self.screen_epoch = "loading", 0, 0
        self.login_mode = ""
        self.control = None
        self.frame_waiter = None
        self._restore()
        try:
            device = json.loads(private_file(self.local, "owner.json"))
            owner, key = device["owner"], device["fingerprint"]
            if (not isinstance(owner, str) or not 0 < len(owner) <= 100 or
                    not isinstance(key, str) or not re.fullmatch("[a-f0-9]{64}", key)):
                raise ValueError()
            self.local_owner, self.local_fingerprint = owner, key
        except FileNotFoundError:
            pass
        except Exception:
            self.issue = "storage"

    def _restore(self):
        try:
            parent = self.path.parent
            info = self.path.lstat()
            if (parent.is_symlink() or not stat.S_ISREG(info.st_mode) or info.st_size > 2048
                    or info.st_nlink != 1 or (os.name == "posix" and
                    (info.st_mode & 0o077 or info.st_uid != os.geteuid() or
                     parent.stat().st_mode & 0o077 or parent.stat().st_uid != os.geteuid()))):
                raise ValueError()
            data = json.loads(self.path.read_text(encoding="utf-8"))
            owner, fingerprint = data["owner"], data["fingerprint"]
            if (not isinstance(owner, str) or not 0 < len(owner) <= 100 or
                    not re.fullmatch("[a-f0-9]{64}", fingerprint)):
                raise ValueError()
            self.owner, self.fingerprint = owner, fingerprint
        except FileNotFoundError:
            pass
        except Exception:
            self.issue = "storage"

    @property
    def pairing(self):
        return bool(self.pair_owner) and time.monotonic() < self.deadline

    @property
    def online(self):
        return self.ws is not None and not self.ws.closed

    def direct(self, owner):
        return bool(owner and self.local_owner == owner and
                    (not self.owner or (self.owner == owner and self.fingerprint == self.local_fingerprint)))

    @property
    def login(self):
        if not self.online:
            return "offline"
        if time.monotonic() - self.seen > (24 if self.stage == "authorized" else 3):
            return "loading"
        return self.stage

    def report(self, stage, mode=None):
        if stage not in ("login", "password", "authorized", "loading"):
            raise Unavailable("invalid")
        mode = mode if stage == "login" and mode in ("qr", "entry", "password") else ""
        if self.login != stage or self.stage != stage or bool(mode) != bool(self.login_mode):
            self.screen_epoch += 1
            self._cancel_frame()
        if self.stage == "authorized" and stage != "authorized":
            self.last_read = 0
            self.covers.clear()
            self.generation += 1
        if stage == "authorized" and self.issue == "web_login":
            self.issue = ""
        self.stage, self.seen, self.login_mode = stage, time.monotonic(), mode

    async def start_control(self, ticket):
        """Start a new ephemeral input channel in the one foreground WebK document."""
        if not self.online or self.login != "login" or not self.login_mode or self.jobs:
            raise Unavailable("web_login")
        ready = asyncio.get_running_loop().create_future()
        self._cancel_frame()
        self.control = ticket, ready
        async with asyncio.timeout(5):
            await self.ws.send_json({"type": "login-open", "ticket": ticket})
            reply = await ready
        if not reply or self.control != (ticket, ready):
            raise Unavailable("web_login")
        key, rect = reply.get("key"), reply.get("rect")
        if (not isinstance(key, str) or not re.fullmatch("[0-9a-f]{64}", key) or
                not isinstance(rect, list) or len(rect) != 4 or
                not all(type(n) is int and n >= 0 for n in rect) or
                rect[2] < 480 or rect[3] < 400 or rect[0]+rect[2] > 800 or rect[1]+rect[3] > 780):
            raise Unavailable("web_structure")
        return {"key": key, "rect": rect,
                **({"frameCheck": True} if reply.get("frameCheck") is True else {})}

    def _cancel_frame(self):
        pending, self.frame_waiter = self.frame_waiter, None
        if pending and not pending[2].done():
            pending[2].set_result(False)

    def frame_checked(self, reply):
        pending = self.frame_waiter
        if (pending and pending[:2] == (reply.get("ticket"), reply.get("frame"))
                and reply.get("mode") in ("qr","entry","password") and not pending[2].done()):
            pending[2].set_result(reply["mode"])

    async def confirm_frame(self, ticket):
        """One outstanding challenge, created only after receipt of this batch."""
        control = self.control
        if (not control or control[0] != ticket or not control[1].done() or self.frame_waiter
                or self.login != "login" or not self.login_mode or self.jobs):
            raise Unavailable("expired")
        ready = asyncio.get_running_loop().create_future()
        frame = secrets.token_urlsafe(18)
        pending = self.frame_waiter = ticket, frame, ready
        try:
            async with asyncio.timeout(2):
                await self.ws.send_json({"type": "login-check", "ticket": ticket, "frame": frame})
                mode = await ready
                if (not mode or self.frame_waiter is not pending or self.control is not control
                        or self.login != "login" or not self.login_mode or self.jobs):
                    raise Unavailable("expired")
                return mode
        finally:
            if self.frame_waiter is pending:
                self._cancel_frame()

    async def forward_control(self, ticket, packet):
        # Fixed-size TweetNaCl boxes only. Neither the gateway nor the service
        # worker has the private key of the official page's isolated world.
        if (not self.control or self.control[0] != ticket or not self.control[1].done() or
                not self.online or self.login != "login" or not self.login_mode or
                self.jobs or not isinstance(packet, bytes) or len(packet) != 200):
            raise Unavailable("expired")
        await self.ws.send_json({"type": "login-input", "ticket": ticket,
                                 "box": base64.b64encode(packet).decode("ascii")})

    async def stop_control(self, ticket):
        if self.control and self.control[0] == ticket:
            self._cancel_frame()
            self.control = None
            if self.online:
                with suppress(RuntimeError, OSError, TimeoutError):
                    async with asyncio.timeout(1):
                        await self.ws.send_json({"type": "login-close", "ticket": ticket})

    def status(self, owner):
        if self.owner:
            if self.owner != owner:
                return {"state": "other"}
            return {"state": "web", "online": self.online, "lastRead":self.last_read,
                    **({"direct": True, "login": self.login} if self.direct(owner) else {}),
                    "error": self.issue if self.online else "web_offline"}
        if self.pairing:
            return {"state": "web_pairing" if self.pair_owner == owner else "busy"}
        return None

    def pair(self, owner):
        if self.local_owner or self.owner or (self.pairing and owner != self.pair_owner):
            raise Unavailable("busy")
        if self.issue == "storage":
            raise Unavailable("storage")
        code = "".join(secrets.choice(CODE_CHARS) for _ in range(12))
        self.pair_owner, self.pair_digest = owner, digest(code)
        self.deadline, self.failures = time.monotonic() + 300, 0
        return {"state": "web_pairing", "code": code, "seconds": 300}

    def cancel(self, owner, code=None):
        if (self.pair_owner != owner or code is not None and
                (not isinstance(code, str) or not code.isascii() or not secrets.compare_digest(self.pair_digest, digest(code)))):
            raise Unavailable("expired")
        self.pair_owner = self.pair_digest = ""
        self.deadline = 0
        return {"state": "idle"}

    def authenticate(self, message):
        if not isinstance(message, dict) or message.get("type") != "hello":
            raise Unavailable("invalid")
        key, code = message.get("device"), message.get("code")
        if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key):
            raise Unavailable("invalid")
        fingerprint = digest(key)
        if message.get("local") is True:
            if (not self.direct(self.local_owner) or self.issue == "storage" or
                    not secrets.compare_digest(fingerprint, self.local_fingerprint)):
                raise Unavailable("web_denied")
            return
        if self.direct(self.local_owner):
            raise Unavailable("web_denied")
        if self.owner:
            if not secrets.compare_digest(fingerprint, self.fingerprint):
                raise Unavailable("web_denied")
            return
        if not self.pairing:
            raise Unavailable("web_denied")
        if (not isinstance(code, str) or not re.fullmatch(r"[A-Z2-9]{12}", code) or
                not secrets.compare_digest(self.pair_digest, digest(code))):
            self.failures += 1
            if self.failures >= 8:
                self.cancel(self.pair_owner)
            raise Unavailable("web_denied")
        self._bind(self.pair_owner, fingerprint)
        self.cancel(self.pair_owner)

    def enable(self, owner):
        if not self.direct(owner) or self.owner or self.pairing:
            raise Unavailable("admin")
        if self.login != "authorized":
            raise Unavailable("web_login" if self.online else "web_offline")
        self._bind(owner, self.local_fingerprint)
        return self.status(owner)

    def _bind(self, owner, fingerprint):
        try:
            account._private_folder(self.var)
            account._write_private(self.path, {"owner": owner, "fingerprint": fingerprint})
        except Exception:
            raise Unavailable("storage") from None
        self.owner, self.fingerprint = owner, fingerprint
        self.generation += 1

    def _drop(self):
        if self.ws is not None and self.direct(self.owner):
            self.covers.clear()
            self.last_read = 0
            self.generation += 1
        self.screen_epoch += 1
        self.stage, self.seen = "loading", 0
        self.login_mode = ""
        self._cancel_frame()
        if self.control and not self.control[1].done():
            self.control[1].set_result(None)
        self.control = None
        self.ws = None
        for job in self.jobs.values():
            if not job.done():
                job.set_result({"error": "web_offline"})
        self.jobs.clear()

    async def close(self):
        old = self.ws
        self._drop()
        self.covers.clear()
        if old and not old.closed:
            await old.close()

    async def unlink(self, owner):
        if not self.owner or self.owner != owner:
            raise Unavailable("admin")
        try:
            if self.path.parent.is_symlink() or self.path.is_symlink():
                raise OSError()
            self.path.unlink(missing_ok=True)
        except OSError:
            raise Unavailable("storage") from None
        self.owner = self.fingerprint = self.issue = ""
        self.last_read = 0
        self.generation += 1
        await self.close()
        return {"state": "idle"}

    async def socket(self, request):
        if not bridge_origin(request):
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(heartbeat=24, receive_timeout=55, max_msg_size=MAX_WIRE, compress=False)
        await ws.prepare(request)
        try:
            async with asyncio.timeout(6):
                hello = await ws.receive()
            if hello.type != WSMsgType.TEXT or len(hello.data) > 512:
                raise Unavailable("invalid")
            init = json.loads(hello.data)
            self.authenticate(init)
            local = init.get("local") is True
            del hello, init
            old = self.ws
            self._drop()
            self.ws, self.issue = ws, ""
            if old and old is not ws:
                await old.close()
            await ws.send_json({"type": "ready", **({"input": 1} if local else {})})
            async for packet in ws:
                if ws is not self.ws or packet.type != WSMsgType.TEXT:
                    break
                if packet.data == "ping":
                    await ws.send_str("pong")
                    continue
                body = json.loads(packet.data)
                if local and isinstance(body, dict) and body.get("type") == "login-state":
                    self.report(body.get("state"), body.get("mode"))
                    continue
                if local and isinstance(body, dict) and body.get("type") == "login-ready":
                    if (self.control and body.get("ticket") == self.control[0]
                            and not self.control[1].done()):
                        self.control[1].set_result(body)
                    continue
                if local and isinstance(body, dict) and body.get("type") == "login-checked":
                    self.frame_checked(body)
                    continue
                if local and isinstance(body, dict) and body.get("type") == "login-interrupted":
                    if self.control and body.get("ticket") == self.control[0]:
                        if not self.control[1].done():
                            self.control[1].set_result(None)
                        self.screen_epoch += 1
                        self._cancel_frame()
                    continue
                if not isinstance(body, dict) or body.get("type") != "result":
                    break
                ticket = body.get("ticket")
                job = self.jobs.get(ticket) if isinstance(ticket, str) else None
                if job and not job.done():
                    job.set_result(body)
        except Unavailable as error:
            with suppress(Exception):
                await ws.send_json({"type": "rejected", "error": str(error)})
        except (OSError, ValueError, RuntimeError, TimeoutError):
            pass
        finally:
            if ws is self.ws:
                self._drop()
            await ws.close()
        return ws

    async def history(self, channel, title, keyword, before):
        if not self.online or not self.owner:
            raise Unavailable("web_offline")
        if self.direct(self.owner) and self.login != "authorized":
            raise Unavailable("web_login")
        if (not re.fullmatch(r"[a-z0-9_]{1,32}", channel) or
                not isinstance(title, str) or not 0 < len(title.strip()) <= 160):
            raise Unavailable("web_mismatch")
        if len(self.jobs) >= 2:
            raise Unavailable("web_busy")
        ticket = secrets.token_urlsafe(24)
        job = self.jobs[ticket] = asyncio.get_running_loop().create_future()
        generation = self.generation
        try:
            # Give the bounded 42 s companion job time to return its response.
            async with asyncio.timeout(43):
                await self.ws.send_json({"type": "read", "channel": channel, "title": title, "ticket": ticket,
                                         "limit": PAGE, "before": before})
                result = await job
            if generation != self.generation:
                raise Unavailable("expired")
            if result.get("error"):
                error = result["error"]
                raise Unavailable(error if isinstance(error, str) and error in ISSUES else "web_structure")
            if result.get("channel") != channel:
                raise Unavailable("web_mismatch")
            raw = result.get("rows")
            if before and raw == [] and result.get("more") is False:
                rows = []
            else:
                rows = decode_rows(raw, keyword, before)
            # Advance over the original messages, including non-matching ones.
            # Never accept an extension-provided cursor or repeat this page.
            cursor = min((int(item["id"]) for item in raw if not before or int(item["id"]) < before), default=0)
            if before and raw and not cursor:
                raise Unavailable("web_structure")
            more = result.get("more") is True and cursor > 1
            self.issue = ""
            self.last_read = int(time.time())
        except (OSError, RuntimeError, TimeoutError):
            self.issue = "web_timeout"
            raise Unavailable(self.issue) from None
        except Unavailable as exc:
            if generation == self.generation:
                self.issue = str(exc)
            raise
        finally:
            self.jobs.pop(ticket, None)
        for row in rows:
            image = row.pop("photo", None)
            if image:
                key = secrets.token_urlsafe(24)
                self.covers[key] = (time.monotonic() + 900, channel, image)
                row["cover"] = key
        while len(self.covers) > 160:
            self.covers.popitem(last=False)
        avatar = jpeg(result.get("avatar"))
        return {"channel":channel, "rows":rows, "more":more, "next":str(cursor) if more else "",
                **({"avatar":"data:image/jpeg;base64," + avatar} if avatar else {}),
                "source":"web", "handle":ticket}

    def cover(self, key, allowed):
        item = self.covers.get(key)
        if not item or item[0] < time.monotonic() or item[1] not in allowed:
            self.covers.pop(key, None)
            raise Unavailable("expired")
        return {"image":"data:image/jpeg;base64," + item[2]}
