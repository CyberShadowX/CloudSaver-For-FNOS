"""One opt-in Telegram binding, owned by the administrator who scanned the QR."""
from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import secrets
import stat
import time

from telethon import errors

if __package__:
    from . import account, telegram_reader as tg
else:
    import account
    import telegram_reader as tg


@dataclass(repr=False)
class Login:
    owner: str
    key: str
    started: float
    state: str = "connecting"
    image: str = ""
    task: asyncio.Task | None = None
    password: asyncio.Future | None = None
    error: str = ""


def credentials(data):
    api_id = str(data.get("apiId", ""))
    digest = data.get("apiHash")
    if (not re.fullmatch(r"[1-9][0-9]{0,9}", api_id) or int(api_id) > 2147483647 or
            not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{32}", digest)):
        raise tg.Unavailable("api_invalid")
    return {"apiId": int(api_id), "apiHash": digest.lower()}


async def close_client(client, revoke=False):
    if not client:
        return False
    done = False
    if revoke:
        with suppress(Exception):
            done = await asyncio.wait_for(client.log_out(), 6)
    with suppress(Exception):
        await asyncio.wait_for(client.disconnect(), 3)
    return bool(done)


class TelegramAccount:
    def __init__(self, var: Path, factory=tg.make_client):
        self.var, self.factory = var, factory
        self.path = var / "private" / "telegram-session.json"
        self.settings = None
        self.client = self.proxy = self.login = None
        self.reader = tg.Reader()
        self.lock = asyncio.Lock()
        self.until = self.next_login = 0
        self.issue = ""
        self.generation = 0
        self._restore()

    def _restore(self):
        try:
            if self.path.parent.is_symlink() or self.path.is_symlink():
                raise ValueError()
            info = self.path.lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 4096 or
                    (os.name == "posix" and (info.st_uid != os.geteuid() or info.st_mode & 0o077 or
                     self.path.parent.stat().st_uid != os.geteuid() or self.path.parent.stat().st_mode & 0o077))):
                raise ValueError()
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if (not isinstance(raw["owner"], str) or not raw["owner"] or
                    not re.fullmatch(r"[A-Za-z0-9_=-]{20,800}", raw["session"])):
                raise ValueError()
            self.settings = {**credentials(raw), "owner": raw["owner"], "session": raw["session"]}
        except FileNotFoundError:
            pass
        except Exception:
            self.issue = "storage"

    def _save(self, settings):
        account._private_folder(self.var)
        account._write_private(self.path, settings)
        self.settings = settings

    def _forget(self):
        self.generation += 1
        self.reader.clear()
        try:
            if self.path.parent.is_symlink() or self.path.is_symlink():
                raise OSError()
            self.path.unlink(missing_ok=True)
        except OSError:
            self.issue = "storage"
            raise tg.Unavailable("storage") from None
        self.settings = None

    def status(self, owner, key=""):
        if self.settings:
            if owner != self.settings["owner"]:
                return {"state": "other"}
            return {"state": "linked", "error": self.issue}
        flow = self.login
        if flow and not flow.task.done():
            if flow.owner != owner or not secrets.compare_digest(flow.key, key):
                return {"state": "busy"}
            return {"state": flow.state, "image": flow.image, "error": flow.error}
        return {"state": "idle", "error": self.issue}

    def _limit(self, error):
        if isinstance(error, errors.FloodWaitError):
            self.until = time.monotonic() + max(1, error.seconds)
        return tg.reason(error)

    async def start(self, owner, body, proxy):
        app = credentials(body)
        async with self.lock:
            if self.settings or (self.login and not self.login.task.done()):
                raise tg.Unavailable("busy")
            if time.monotonic() < max(self.next_login, self.until):
                raise tg.Unavailable("rate")
            if self.issue == "storage" and (self.path.exists() or self.path.is_symlink()):
                raise tg.Unavailable("storage")
            self.next_login = time.monotonic() + 4
            self.issue = ""
            self.login = flow = Login(owner, secrets.token_urlsafe(24), time.monotonic())
            flow.task = asyncio.create_task(self._login(flow, app, proxy))
            return {"state": "connecting", "key": flow.key}

    async def _login(self, flow, app, proxy):
        client = None
        signed_in = False
        try:
            client = self.factory(app, proxy, login=True)
            async with asyncio.timeout(180):
                await asyncio.wait_for(client.connect(), 12)
                qr = await asyncio.wait_for(client.qr_login(), 12)
                while True:
                    flow.image = tg.qr_image(qr.url)
                    flow.state = "scan"
                    try:
                        user = await qr.wait()
                        break
                    except TimeoutError:
                        flow.state, flow.image = "connecting", ""
                        await asyncio.wait_for(qr.recreate(), 10)
                    except errors.SessionPasswordNeededError:
                        flow.image = ""
                        user = await self._two_factor(client, flow)
                        break
                signed_in = True
                flow.state, flow.image = "connecting", ""
                if not user or user.bot or self.login is not flow:
                    raise tg.Unavailable("cancelled")
                try:
                    self._save({**app, "owner": flow.owner, "session": client.session.save()})
                except Exception:
                    raise tg.Unavailable("storage") from None
                # Tear down the QR connection. Channel reads use an independent
                # connection with updates disabled from its very first request.
                signed_in = False
                self.generation += 1
                self.issue = ""
        except TimeoutError:
            self.issue = "expired" if time.monotonic() - flow.started > 175 else "network"
        except Exception as error:
            self.issue = self._limit(error)
        finally:
            flow.password = None
            flow.image = ""
            await close_client(client, signed_in)

    async def _two_factor(self, client, flow):
        for _ in range(3):
            flow.state = "password"
            flow.password = asyncio.get_running_loop().create_future()
            try:
                return await asyncio.wait_for(client.sign_in(password=await flow.password), 15)
            except errors.PasswordHashInvalidError:
                flow.error = "password_invalid"
            finally:
                flow.password = None
        raise tg.Unavailable("password_invalid")

    async def answer(self, owner, key, password=None):
        async with self.lock:
            flow = self.login
            if not flow or flow.task.done() or flow.owner != owner or not secrets.compare_digest(flow.key, key):
                raise tg.Unavailable("expired")
            if password is None:
                flow.task.cancel()
                await asyncio.gather(flow.task, return_exceptions=True)
                self.login = None
                return self.status(owner)
            if (not flow.password or flow.password.done() or not isinstance(password, str) or
                    not 1 <= len(password) <= 256):
                raise tg.Unavailable("password_invalid")
            flow.state, flow.error = "connecting", ""
            flow.password.set_result(password)
            return {"state": "connecting"}

    async def _connect(self, owner, proxy):
        if proxy is False:
            raise tg.Unavailable("proxy")
        if not self.settings or self.settings["owner"] != owner:
            raise tg.Unavailable("login")
        if self.client and (self.proxy != proxy or not self.client.is_connected()):
            await close_client(self.client)
            self.client = None
        if self.client is None:
            client = self.factory(self.settings, proxy)
            try:
                await client.connect()
                if not await client.get_me(input_peer=True):
                    raise tg.Unavailable("revoked")
            except BaseException:
                await close_client(client)
                raise
            self.client, self.proxy = client, proxy
        return self.client

    async def use(self, owner, proxy, op, *args):
        generation = self.generation
        try:
            if time.monotonic() < self.until:
                raise tg.Unavailable("rate")
            async with asyncio.timeout(13):
                async with self.lock:
                    if generation != self.generation:
                        raise tg.Unavailable("login")
                    if self.issue == "storage":
                        raise tg.Unavailable("storage")
                    client = await self._connect(owner, proxy)
                value = await op(client, *args)
                if generation != self.generation:
                    raise tg.Unavailable("login")
                self.issue = ""
                return value
        except Exception as error:
            code = self._limit(error)
            if generation == self.generation and code == "revoked":
                async with self.lock:
                    if generation == self.generation and self.settings and self.settings["owner"] == owner:
                        self.issue = "revoked"
                        old, self.client = self.client, None
                        try:
                            self._forget()
                        finally:
                            await close_client(old)
            raise tg.Unavailable(code) from None

    async def logout(self, owner, proxy):
        async with self.lock:
            if not self.settings or self.settings["owner"] != owner:
                raise tg.Unavailable("login")
            revoke = False
            if proxy is not False:
                with suppress(Exception):
                    await asyncio.wait_for(self._connect(owner, proxy), 7)
                    revoke = True
            client, self.client = self.client, None
            try:
                self._forget()
            finally:
                revoked = await close_client(client, revoke)
            self.issue = "" if revoked else "local_only"
            return self.status(owner)

    async def close(self):
        if self.login and not self.login.task.done():
            self.login.task.cancel()
            await asyncio.gather(self.login.task, return_exceptions=True)
        await close_client(self.client)
        self.client = None
        self.reader.clear()
