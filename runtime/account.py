"""Login account set from the fnOS install/settings wizard instead of registration codes.

The wizard values arrive as environment variables in ``install_callback`` and
``config_callback``. They are validated, written once to a private request file
(0600, package user only) and applied by the running service: the first
administrator is created through the official register API on the loopback
backend, an existing administrator is updated through ``account.cjs``. The
request file is deleted after every attempt; only a password-free status remains.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import stat

USERNAME_FIELD = "wizard_username"
PASSWORD_FIELD = "wizard_password"
# A strict subset of upstream rules (3-20 characters, no spaces or Chinese; 6-64 characters).
USERNAME_PATTERN = r"^[A-Za-z0-9_.@-]{3,20}$"
PASSWORD_PATTERN = r"^[\x21-\x7e]{6,64}$"
MAX_REQUEST_BYTES = 4096

STATUS_MESSAGES = {
    "ready": "",
    "pending": "正在应用安装向导中设置的账号，请稍候刷新页面。",
    "account_username_taken": "该用户名已被其他账号使用。请到飞牛「应用中心 → CloudSaver → 设置」换一个用户名后重新提交。",
    "account_admin_ambiguous": "存在多个管理员账号。请到飞牛「应用中心 → CloudSaver → 设置」填写要重设的管理员用户名。",
    "account_apply_failed": "账号设置未能完成。请到飞牛「应用中心 → CloudSaver → 设置」重新提交用户名和密码。",
}


class AccountError(RuntimeError):
    pass


def wizard_environment_keys(environment) -> list[str]:
    """Wizard values may persist in later hook environments; never pass them on."""
    return [key for key in environment if key.startswith("wizard_")]


def validate(username, password) -> tuple[str, str]:
    if not isinstance(username, str) or not re.fullmatch(USERNAME_PATTERN, username):
        raise AccountError("invalid_account_username")
    if not isinstance(password, str) or not re.fullmatch(PASSWORD_PATTERN, password):
        raise AccountError("invalid_account_password")
    return username, password


def _private_folder(var: Path) -> Path:
    folder = var / "private"
    if folder.is_symlink():
        raise AccountError("unsafe_private_directory")
    folder.mkdir(mode=0o700, exist_ok=True)
    if not folder.is_dir() or (hasattr(os, "geteuid") and folder.stat().st_uid != os.geteuid()):
        raise AccountError("unsafe_private_directory")
    folder.chmod(0o700)
    return folder


def request_path(var: Path) -> Path:
    return var / "private" / "account-request.json"


def status_path(var: Path) -> Path:
    return var / "private" / "account-status.json"


def _write_private(path: Path, value: dict) -> None:
    temporary = path.with_name(path.name + f".{os.getpid()}.pending")
    if temporary.is_symlink() or temporary.exists():
        temporary.unlink()
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
        json.dump(value, stream, sort_keys=True)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    if path.is_symlink():
        path.unlink()
    os.replace(temporary, path)


def save_request(var: Path, environment) -> bool:
    """Record the wizard account. Returns False when the wizard supplied nothing."""
    username = environment.get(USERNAME_FIELD)
    password = environment.get(PASSWORD_FIELD)
    if username is None and password is None:
        return False
    username, password = validate((username or "").strip(), password or "")
    folder = _private_folder(var)
    # Status first: the running service may apply the request (and record its result) at once.
    _write_private(folder / "account-status.json", {"state": "pending"})
    _write_private(folder / "account-request.json", {"username": username, "password": password})
    return True


def _read_private(path: Path) -> dict | None:
    try:
        metadata = path.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(metadata.st_mode) or metadata.st_size > MAX_REQUEST_BYTES
            or (hasattr(os, "geteuid") and metadata.st_uid != os.geteuid())):
        raise AccountError("unsafe_account_file")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise AccountError("unsafe_account_file")
    return value


def take_request(var: Path) -> tuple[str, str] | None:
    """Read and delete the pending request; the password never stays on disk."""
    path = request_path(var)
    try:
        value = _read_private(path)
    except (AccountError, ValueError, UnicodeError):
        path.unlink(missing_ok=True)
        raise AccountError("account_apply_failed") from None
    if value is None:
        return None
    path.unlink(missing_ok=True)
    try:
        return validate(value.get("username"), value.get("password"))
    except AccountError:
        raise AccountError("account_apply_failed") from None


def record_status(var: Path, state: str) -> None:
    if state not in STATUS_MESSAGES:
        state = "account_apply_failed"
    _write_private(_private_folder(var) / "account-status.json", {"state": state})


def read_status(var: Path) -> dict:
    """Public, password-free status for the login page."""
    try:
        value = _read_private(status_path(var)) or {}
    except (AccountError, OSError, ValueError, UnicodeError):
        value = {}
    state = value.get("state")
    if state not in STATUS_MESSAGES:
        state = "unknown"
    return {"state": state, "message": STATUS_MESSAGES.get(state, "")}
