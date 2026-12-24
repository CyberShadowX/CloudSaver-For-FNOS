"""Narrow Telegram client interface for a configured public broadcast channel.

Only resolve the requested username. Never enumerate dialogs, join a channel,
mark messages read or fetch files supplied by a publisher.
"""
from __future__ import annotations

import asyncio
import base64
import datetime as dt
import logging
import secrets
import time
from collections import OrderedDict

import segno
from telethon import TelegramClient, errors, functions, types, utils
from telethon.sessions import StringSession

PAGE = 40
SEARCH_PAGE = 20
APP_VERSION = "1.1.14"
PRIVATE_LOG = logging.getLogger("CloudSaver.telegram.local")
PRIVATE_LOG.propagate = False
PRIVATE_LOG.addHandler(logging.NullHandler())


class Unavailable(Exception):
    """Only short public reasons, never Telegram exception text."""


class ChannelClient(TelegramClient):
    """Telethon 1.46.0 normally requests account-wide differences even with
    catch_up=False. This reader has no chat state. Dispatch only QR events.
    """
    async def _on_login(self, user):
        self._mb_entity_cache.set_self_user(user.id, user.bot, user.access_hash)
        self._authorized = True
        return user

    async def _update_loop(self):
        while self.is_connected():
            packet = await self._updates_queue.get()
            if not self._no_updates:
                for update in getattr(packet, "updates", (getattr(packet, "update", packet),)):
                    if isinstance(update, types.UpdateLoginToken):
                        await self._dispatch_update(update)
                update = None
            packet = None


def make_client(settings, proxy, *, login=False):
    if proxy is False:
        raise Unavailable("proxy")
    return ChannelClient(
        StringSession(settings.get("session", "")), settings["apiId"], settings["apiHash"],
        proxy=proxy, timeout=7, connection_retries=0, request_retries=1, retry_delay=0,
        receive_updates=login, catch_up=False, flood_sleep_threshold=0,
        device_model="CloudSaver on fnOS", system_version="Linux", app_version=APP_VERSION,
        base_logger=PRIVATE_LOG,
    )


def qr_image(url):
    return segno.make_qr(url, error="m").png_data_uri(scale=6, border=4)


def _caption(message):
    """Keep Telegram's displayed text and explicit link targets as data, never HTML."""
    body = (message.message or "")[:8192]
    urls = []
    for entity, label in message.get_entities_text():
        if isinstance(entity, types.MessageEntityTextUrl):
            urls.append([label[:64], entity.url[:2048]])
        elif isinstance(entity, types.MessageEntityUrl):
            urls.append(["", label[:2048]])
    buttons = []
    for row in getattr(message.reply_markup, "rows", ()):
        for button in row.buttons:
            url = getattr(getattr(button, "type", button), "url", None)
            if url:
                buttons.append([str(button.text)[:64], url[:2048]])
    if not body and not buttons:
        return None
    return {"id": str(message.id), "date": message.date.astimezone(dt.timezone.utc).isoformat(),
            "text": body, "urls": urls[:100], "buttons": buttons[:100]}


class Reader:
    """Short-lived handles are scoped to an already authorised session, never to a supplied peer ID."""
    def __init__(self):
        self.handles = OrderedDict()
        self.photos = asyncio.Semaphore(3)

    def clear(self):
        self.handles.clear()

    def remember(self, channel, kind, value):
        key = secrets.token_urlsafe(24)
        self.handles[key] = (time.monotonic() + 900, channel, kind, value)
        while len(self.handles) > 640:
            self.handles.popitem(last=False)
        return key

    def resolve(self, key, kind, allowed):
        handle = self.handles.get(key)
        if not handle or handle[0] <= time.monotonic() or handle[1] not in allowed or handle[2] != kind:
            raise Unavailable("expired")
        return handle[1], handle[3]

    async def history(self, client, channel, keyword, before):
        result = await client(functions.contacts.ResolveUsernameRequest(channel))
        if not isinstance(result.peer, types.PeerChannel):
            raise Unavailable("not_channel")
        peer = next((item for item in result.chats if isinstance(item, types.Channel)
                     and item.broadcast and item.id == result.peer.channel_id), None)
        if not peer:
            raise Unavailable("not_channel")
        names = [peer.username] + [a.username for a in (peer.usernames or ()) if a.active]
        if channel not in {name.lower() for name in names if name}:
            raise Unavailable("not_channel")
        if peer.noforwards:
            raise Unavailable("protected")
        limit = SEARCH_PAGE if keyword else PAGE
        messages = await client.get_messages(peer, limit=limit + 1, offset_id=before,
                                              search=keyword or None, wait_time=0)
        rows = []
        for item in messages[:limit]:
            if (not isinstance(item, types.Message) or item.noforwards or
                    getattr(item.peer_id, "channel_id", None) != peer.id):
                continue
            row = _caption(item)
            if row:
                if item.photo and isinstance(item.media, types.MessageMediaPhoto):
                    row["cover"] = self.remember(channel, "cover", item.photo)
                rows.append(row)
        more = len(messages) > limit
        return {"rows": rows, "channel": channel, "handle": self.remember(channel, "channel", peer),
                "more": more, "next": str(messages[limit - 1].id) if more else ""}

    async def cover(self, client, key, allowed):
        _, photo = self.resolve(key, "cover", allowed)
        sizes = [size for size in photo.sizes if isinstance(size, types.PhotoSize)
                 and 0 < size.size <= 180_000 and max(size.w, size.h) <= 650]
        if not sizes:
            raise Unavailable("no_cover")
        size = max(sizes, key=lambda s: s.w * s.h)
        async with self.photos:
            data = await client.download_media(photo, file=bytes, thumb=size)
        if not data or len(data) > 180_000 or not data.startswith(b"\xff\xd8"):
            raise Unavailable("no_cover")
        return {"image": "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii")}

    async def sponsored(self, client, key, allowed):
        channel, peer = self.resolve(key, "channel", allowed)
        result = await client(functions.messages.GetSponsoredMessagesRequest(utils.get_input_peer(peer)))
        messages = []
        for ad in getattr(result, "messages", ()):
            if not isinstance(ad, types.SponsoredMessage):
                continue
            messages.append({"key": self.remember(channel, "sponsor", ad.random_id),
                             "title": ad.title, "text": ad.message, "url": ad.url, "button": ad.button_text,
                             "info": "\n".join(filter(None, [ad.sponsor_info, ad.additional_info]))})
        return {"messages": messages}

    async def impression(self, client, key, allowed, click):
        _, random_id = self.resolve(key, "sponsor", allowed)
        action = functions.messages.ClickSponsoredMessageRequest if click else functions.messages.ViewSponsoredMessageRequest
        await client(action(random_id=random_id))
        return {}


def reason(exc):
    if isinstance(exc, Unavailable):
        return str(exc)
    if isinstance(exc, errors.PasswordHashInvalidError):
        return "password_invalid"
    if isinstance(exc, (errors.AuthKeyDuplicatedError, errors.UnauthorizedError)):
        return "revoked"
    if isinstance(exc, (errors.ChannelPrivateError, errors.UserNotParticipantError)):
        return "join_required"
    if isinstance(exc, (errors.ApiIdInvalidError, errors.ApiIdPublishedFloodError)):
        return "api_invalid"
    if isinstance(exc, errors.FloodWaitError):
        return "rate"
    if isinstance(exc, (TimeoutError, ConnectionError, OSError)):
        return "network"
    return "unavailable"
