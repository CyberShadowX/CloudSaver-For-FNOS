#!/usr/bin/env python3
"""One-time root migration from CloudSaver 1.0.0-1.0.3 (run-as=root) to 1.0.4+ (run-as=package).

1.0.3 and earlier created several state entries as root. fnOS does not change their owner
when an app switches to ``run-as=package``, and it still runs the *old* ``cmd/main stop``
(which refuses non-root state) at the start of the upgrade. This tool therefore:

1. stops CloudSaver through App Center while the old code still works, and refuses to
   continue while any process of the CloudSaver account is still alive;
2. hands every root-owned entry inside the app data directory to the CloudSaver account
   (contents are not changed) and restores the package user's access to the directory;
3. replaces the old ``cmd/main`` and ``cmd/uninstall_init`` with inert stubs, so the
   old version stays stopped and the next App Center upgrade can proceed.

Rollback material is kept in a root-only directory beside the data directory, never in a
location the application account can write. Ownership changes walk the tree through
directory file descriptors without following symbolic links. Usage (on the NAS):

    sudo python3 migrate_legacy_layout.py            # show what would change
    sudo python3 migrate_legacy_layout.py --apply    # migrate, then install the 1.0.4+ FPK
    sudo python3 migrate_legacy_layout.py --rollback # undo, while 1.0.3 is still installed
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time

APP = "CloudSaver"
APP_HOME = Path("/var/apps") / APP
LEGACY_VERSIONS = ("1.0.0", "1.0.1", "1.0.2", "1.0.3")
STUBS = {
    "main": "#!/bin/sh\n# Installed by migrate_legacy_layout.py: legacy hooks retired until upgrade.\n"
            "case \"$1\" in\n  status) exit 3 ;;\n  stop) exit 0 ;;\n"
            "  *) echo 'CloudSaver 已完成迁移，请在应用中心安装 1.0.4 或更高版本完成升级。'"
            " > \"${TRIM_TEMP_LOGFILE:-/dev/null}\"; exit 1 ;;\nesac\n",
    "uninstall_init": "#!/bin/sh\n# Installed by migrate_legacy_layout.py.\nexit 0\n",
}
DIRECTORY_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)


def fail(message: str) -> None:
    print("错误：" + message, file=sys.stderr)
    raise SystemExit(1)


def manifest() -> dict:
    text = (APP_HOME / "manifest").read_text(encoding="utf-8")
    return {key.strip(): value.strip() for line in text.splitlines() if "=" in line
            for key, value in [line.split("=", 1)]}


def app_status() -> str:
    result = subprocess.run(["appcenter-cli", "status", APP], capture_output=True, text=True, timeout=60)
    return (result.stdout.strip().splitlines() or [""])[0].strip()


def account_processes(uid: int, proc: Path = Path("/proc")) -> list[int]:
    found = []
    for entry in proc.iterdir():
        if entry.name.isdecimal():
            try:
                if entry.stat().st_uid == uid:
                    found.append(int(entry.name))
            except OSError:
                continue
    return found


def wait_stopped(uid: int) -> None:
    subprocess.run(["appcenter-cli", "stop", APP], capture_output=True, text=True, timeout=180)
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if app_status() == "stopped" and not account_processes(uid):
            return
        time.sleep(2)
    fail("CloudSaver 未能在 3 分钟内完全停止（应用账户仍有进程），请稍后重试。")


def safe_relative(name: str) -> tuple[str, ...]:
    parts = tuple(name.split("/"))
    if not name or name.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise ValueError("unsafe entry name")
    return parts


def walk(var: Path):
    """Yield (relative name, parent dir fd, entry name, lstat) without following links."""
    def visit(fd: int, prefix: str):
        for name in sorted(os.listdir(fd)):
            info = os.lstat(name, dir_fd=fd)
            relative = prefix + name
            yield relative, fd, name, info
            if stat.S_ISDIR(info.st_mode):
                child = os.open(name, DIRECTORY_FLAGS, dir_fd=fd)
                try:
                    if os.fstat(child).st_ino != info.st_ino:
                        raise RuntimeError("directory changed during walk")
                    yield from visit(child, relative + "/")
                finally:
                    os.close(child)
    root = os.open(var, DIRECTORY_FLAGS)
    try:
        yield from visit(root, "")
    finally:
        os.close(root)


def chown_entries(var: Path, names: set[str], uid: int, gid: int) -> list[str]:
    """Change owner of the named entries, resolving every path component through directory fds."""
    changed = []
    for relative, fd, name, _ in walk(var):
        if relative in names:
            os.chown(name, uid, gid, dir_fd=fd, follow_symlinks=False)
            changed.append(relative)
    return changed


def locate():
    import pwd
    if os.geteuid() != 0:
        fail("请使用 sudo 以管理员身份运行。")
    if not APP_HOME.is_dir():
        fail("没有找到已安装的 CloudSaver。")
    var = (APP_HOME / "var").resolve(strict=True)
    if not re.fullmatch(r"/vol[0-9]+/@appdata/" + re.escape(APP), str(var)):
        fail("CloudSaver 数据目录位置异常，已停止。")
    # Root-only rollback material beside (not inside) the application's data directory.
    return var, pwd.getpwnam(APP), var.parent / (APP + "-legacy-migration")


def private_state(state: Path) -> None:
    info = state.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) & 0o077:
        fail("回滚资料目录的权限异常，已停止。")


def apply(var: Path, account, state: Path) -> None:
    info = manifest()
    privilege = json.loads((APP_HOME / "config/privilege").read_text(encoding="utf-8"))
    if info.get("version") not in LEGACY_VERSIONS or privilege["defaults"]["run-as"] != "root":
        fail("当前安装不是 1.0.3 及更早的 root 版本，不需要迁移。")
    if os.path.lexists(state):
        private_state(state)
        if (state / "rollback.json").exists():
            fail("已经迁移过。如需撤销请使用 --rollback。")
        shutil.rmtree(state)  # an earlier attempt stopped before recording anything
    print("1/4 通过应用中心停止 CloudSaver …")
    wait_stopped(account.pw_uid)
    entries = sorted(relative for relative, _, _, entry in walk(var) if entry.st_uid == 0)
    acl = subprocess.run(["getfacl", "-c", "-p", "--", str(var)], capture_output=True, text=True,
                         check=True).stdout
    print(f"2/4 保存回滚资料（{len(entries)} 个 root 所有的条目）…")
    os.mkdir(state, 0o700)
    commands = {}
    for name in STUBS:
        shutil.copy2(APP_HOME / "cmd" / name, state / ("cmd-" + name), follow_symlinks=False)
        commands[name] = hashlib.sha256((state / ("cmd-" + name)).read_bytes()).hexdigest()
    record = {"version": info["version"], "var": str(var), "var_mode": stat.S_IMODE(var.stat().st_mode),
              "var_acl": acl, "root_owned": entries, "commands": commands}
    pending = state / "rollback.json.pending"
    pending.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(pending, state / "rollback.json")
    print("3/4 把这些条目交给 CloudSaver 应用账户（内容不变）…")
    if account_processes(account.pw_uid):
        fail("应用账户在迁移期间出现了进程，已停止。请用 --rollback 撤销后重试。")
    chown_entries(var, set(entries), account.pw_uid, account.pw_gid)
    os.chmod(var, 0o770)
    subprocess.run(["setfacl", "-m", f"u:{APP}:rwx", "--", str(var)], check=True)
    print("4/4 停用旧版本的启动脚本，等待升级 …")
    for name, content in STUBS.items():
        target = APP_HOME / "cmd" / name
        pending = target.with_name(name + ".migrating")
        pending.write_text(content, encoding="utf-8")
        pending.chmod(0o755)
        os.replace(pending, target)
    left = [name for name in ("private", "runtime", "bin", "runtime-options.json")
            if (var / name).exists() and (var / name).lstat().st_uid != account.pw_uid]
    if left:
        fail("仍有目录未完成迁移：" + ", ".join(left))
    print("完成。现在请在应用中心手动安装 CloudSaver 1.0.4 或更高版本的 FPK，按提示完成升级。")


def rollback(var: Path, account, state: Path) -> None:
    if not os.path.lexists(state):
        fail("没有找到迁移记录，无法回滚。")
    private_state(state)
    if manifest().get("version") not in LEGACY_VERSIONS:
        fail("已经升级到新版本，不能回滚到 root 布局。请改用新版本的备份恢复流程。")
    record = json.loads((state / "rollback.json").read_text(encoding="utf-8"))
    if record.get("var") != str(var):
        fail("迁移记录与当前数据目录不一致，已停止。")
    names = set(record["root_owned"])
    for name in names:
        safe_relative(name)
    wait_stopped(account.pw_uid)
    for name, expected in record["commands"].items():
        if name not in STUBS:
            fail("迁移记录包含未知脚本，已停止。")
        source = state / ("cmd-" + name)
        if source.is_symlink() or hashlib.sha256(source.read_bytes()).hexdigest() != expected:
            fail("保存的原始脚本已被改动，已停止。")
        target = APP_HOME / "cmd" / name
        pending = target.with_name(name + ".restoring")
        shutil.copy2(source, pending, follow_symlinks=False)
        os.chown(pending, 0, 0)
        os.replace(pending, target)
    chown_entries(var, names, 0, 0)
    os.chmod(var, record["var_mode"])
    # --set-file applies to the named directory only; "# file:" headers in the text are ignored.
    subprocess.run(["setfacl", "--set-file=-", "--", str(var)], input=record["var_acl"], text=True, check=True)
    shutil.rmtree(state)
    print("已回滚到迁移前的 root 布局，可在应用中心重新启动 1.0.3。")


def main() -> None:
    global APP, APP_HOME
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--apply", action="store_true", help="执行迁移")
    group.add_argument("--rollback", action="store_true", help="撤销迁移（仍为 1.0.3 及更早版本时）")
    parser.add_argument("--app", default="CloudSaver", help=argparse.SUPPRESS)  # rehearsal on a renamed copy
    args = parser.parse_args()
    APP, APP_HOME = args.app, Path("/var/apps") / args.app
    var, account, state = locate()
    if args.apply:
        apply(var, account, state)
    elif args.rollback:
        rollback(var, account, state)
    else:
        info = manifest()
        entries = [relative for relative, _, _, entry in walk(var) if entry.st_uid == 0]
        print(f"已安装版本：{info.get('version')}；数据目录中 root 所有的条目：{len(entries)} 个。")
        print("确认后执行：sudo python3 migrate_legacy_layout.py --apply")


if __name__ == "__main__":
    main()
