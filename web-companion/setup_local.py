"""One-time, same-host registration for the optional CloudSaver login window.

Run from this private, root-owned service directory on fnOS. It does not start
Docker or read any Telegram profile. Do not copy the generated files elsewhere.
"""
import hashlib
import json
import os
import pwd
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import sys


def require(condition, message):
    if not condition:
        raise ValueError(message)


def private_dir(path, uid):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid and
            not info.st_mode & 0o077, "Expected private directory")


def read_file(path, uid, mode=0o600):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_nlink == 1 and
            stat.S_IMODE(info.st_mode) == mode and info.st_size <= 4096, "Unsafe local file")
    return path.read_text(encoding="utf8")


def new_file(path, text, mode=0o600):
    with path.open("x", encoding="utf8") as f:
        f.write(text)
        os.fchmod(f.fileno(), mode)


def install(root, var):
    os.umask(0o077)
    require(os.geteuid() == 0 and root == Path.cwd(), "Run as root in the service directory")
    private_dir(root, 0)
    ext = root / "extension"
    require(ext.resolve(strict=True) == ext and ext.is_dir() and ext.stat().st_uid == 0
            and not ext.stat().st_mode & 0o022, "Unsafe extension directory")
    env = root / ".env"
    prior = read_file(env, 0)
    require(re.search(r"(?m)^CS_WEB_PASSWORD=.{16,}$", prior), "Configure a separate desktop password first")
    require(re.fullmatch(r"/[A-Za-z0-9_@./-]+", str(var)) and var.name == "CloudSaver",
            "Unexpected app path")
    run = var / "run"
    account = pwd.getpwnam("CloudSaver")
    uid, gid = account.pw_uid, run.lstat().st_gid
    require(uid > 0 and gid > 0 and var.stat().st_uid in (0, uid)
            and gid in os.getgrouplist(account.pw_name, account.pw_gid)
            and (var / "data").lstat().st_uid == uid, "Unexpected app owner")
    private_dir(run, uid)
    base = run / "telegram-web"
    wanted = {"CS_APP_UID": str(uid), "CS_APP_GID": str(gid), "CS_LOGIN_DIR": str(base),
              "COMPOSE_FILE": "compose.yaml:compose.local.yaml"}
    additions = []
    for key, val in wanted.items():
        found = re.findall(r"(?m)^" + key + "=(.*)$", prior)
        require(not found or found == [val], "Existing Compose setting does not match")
        if not found:
            additions.append(key + "=" + val)
    # Unpacked extensions can keep a stale service worker after a container
    # rebuild. Version only the local mount, never the actual browser profile.
    rev = "-local-" + hashlib.sha256(b"".join((ext / name).read_bytes()
          for name in ("manifest.json","worker.js","reader.js","login.js","nacl-fast.min.js"))).hexdigest()[:12]
    old_rev = re.findall(r"(?m)^CS_WEB_REV=(.*)$", prior)
    if old_rev != [rev]:
        require(not old_rev or len(old_rev) == 1 and re.fullmatch("-local-[a-f0-9]{12}",old_rev[0]),
                "Unexpected extension registration")
        prior = re.sub(r"(?m)^CS_WEB_REV=.*\n?", "", prior)
        additions.append("CS_WEB_REV=" + rev)
    # Parent directory is 0700 on the host. Only the isolated browser sees
    # this file through its read-only extension mount. Never put it in a ZIP.
    device = ext / "device.local.json"
    viewers = re.findall(r"(?m)^CS_LOGIN_VIEWER=(.*)$", prior)
    require(len(viewers) <= 1 and (not viewers or re.fullmatch("[a-f0-9]{64}", viewers[0])),
            "Invalid viewer key")
    # Stage outside the extension. An interrupted first install can be retried
    # using the same values without disabling a prior manual installation.
    pending = root / ".env.pending-login"
    if not pending.exists():
        token = (json.loads(read_file(device, 0, 0o644))["device"] if device.exists()
                 else secrets.token_hex(32))
        new_file(pending, json.dumps({"device": token,
                                      "viewer": viewers[0] if viewers else secrets.token_hex(32)}))
    values = json.loads(read_file(pending, 0))
    key, view = values["device"], values["viewer"]
    require(re.fullmatch(r"[a-f0-9]{64}", key) and re.fullmatch(r"[a-f0-9]{64}", view)
            and (not viewers or view == viewers[0]) and (not device.exists() or
            json.loads(read_file(device, 0, 0o644))["device"] == key), "Invalid pending registration")
    fingerprint = hashlib.sha256(key.encode("ascii")).hexdigest()
    if not viewers:
        additions.append("CS_LOGIN_VIEWER=" + view)
    # All operations in the app's tree (including SQLite) run as its own user.
    child = os.fork()
    if not child:
        try:
            os.setgroups([])
            os.setgid(gid)
            os.setuid(uid)
            db = var / "data" / "database.sqlite"
            require(db.resolve(strict=True) == db and db.is_file(), "Missing app database")
            con = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
            try:
                users = con.execute("SELECT userId FROM users WHERE role=1 AND status='active' "
                                    "AND disabledAt IS NULL AND deletedAt IS NULL LIMIT 2").fetchall()
            finally:
                con.close()
            require(len(users) == 1 and isinstance(users[0][0], str) and 0 < len(users[0][0]) <= 100,
                    "Requires a single active administrator")
            binding = {"owner": users[0][0], "fingerprint": fingerprint}
            prior_link = var / "private" / "telegram-web.json"
            if prior_link.exists():
                require(json.loads(read_file(prior_link, uid)) == binding, "Already paired")
            for directory in (base, base / "socket"):
                directory.mkdir(mode=0o700, exist_ok=True)
                private_dir(directory, uid)
            owner = base / "owner.json"
            if owner.exists():
                require(json.loads(read_file(owner, uid)) == binding, "Existing registration differs")
            viewer = base / "viewer"
            if not viewer.exists():
                new_file(viewer, view)
            require(read_file(viewer, uid) == view, "Invalid viewer configuration")
            if not owner.exists():
                new_file(owner, json.dumps(binding))
        except Exception:
            os._exit(1)
        os._exit(0)
    require(os.waitpid(child, 0)[1] == 0,
            "Check app permissions, single active administrator and previous manual pairing")
    if additions:
        tmp = root / ".env.cloudsaver-new"
        updated = prior.rstrip("\n") + "\n" + "\n".join(additions) + "\n"
        if not tmp.exists():
            new_file(tmp, updated)
        require(read_file(tmp, 0) == updated, "Inconsistent environment update")
        tmp.replace(env)
    if not device.exists():
        staged = root / ".env.device-new"
        content = json.dumps({"device": key})
        if not staged.exists():
            new_file(staged, content, 0o644)
        require(read_file(staged, 0, 0o644) == content, "Inconsistent device update")
        staged.replace(device)
    pending.unlink()
    print("Local browser registered. Start Compose, then sign in from CloudSaver.")


if __name__ == "__main__":
    try:
        install(Path(__file__).resolve().parent, Path("/var/apps/CloudSaver/var").resolve(strict=True))
    except Exception as exc:
        sys.exit(str(exc) if type(exc) is ValueError else "Could not register the local browser")
