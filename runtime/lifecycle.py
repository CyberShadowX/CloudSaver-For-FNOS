"""fnOS lifecycle entry. Every hook and the service run as the dedicated package user.

App Center starts hooks with ``run-as=package``; nothing here needs or accepts root.
Failures are reported to App Center through ``TRIM_TEMP_LOGFILE`` in plain Chinese.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import json
import os
import re
from pathlib import Path
import signal
import socket
import stat
import subprocess
import sys
import time


VENDOR_FLAGS = ("AIOHTTP_NO_EXTENSIONS", "YARL_NO_EXTENSIONS", "MULTIDICT_NO_EXTENSIONS",
                "PROPCACHE_NO_EXTENSIONS", "FROZENLIST_NO_EXTENSIONS")
MESSAGES = {
    "application_user_required": "CloudSaver 必须由应用中心以应用专用用户运行，请在应用中心中启动或停止。",
    "application_port_in_use": "启动失败：CloudSaver 的网页端口或其内部后端端口已被占用。请停止占用端口的程序后重试。",
    "invalid_service_port": "应用中心提供的服务端口无效，请重新安装 CloudSaver。",
    "clean_shutdown_not_confirmed": "上次停止未完成清理，无法确认数据已安全保存。详细原因见应用数据目录 private/lifecycle.log。",
    "shutdown_receipt_missing": "上次停止未完成清理，无法确认数据已安全保存。详细原因见应用数据目录 private/lifecycle.log。",
    "legacy_root_layout": "检测到 1.0.3 及更早版本留下的 root 目录。请先按 GitHub 项目说明执行一次迁移命令，再重新升级或启动。",
    "service_start_failed_check_private_log": "CloudSaver 服务未能启动。详细原因见应用数据目录 private/lifecycle.log 和 logs/service.log。",
    "service_start_timed_out": "CloudSaver 服务在 120 秒内未就绪，已停止。请稍后在应用中心重试。",
    "service_still_stopping_no_forced_kill": "CloudSaver 仍在保存数据并停止，请稍后再试。",
    "python_too_old": "系统 Python 版本过低（需要 3.11 及以上），请升级飞牛 fnOS 后重试。",
    "invalid_account_username": "登录用户名需为 3–20 位英文字母、数字或 _ . @ -，请重新填写。",
    "invalid_account_password": "登录密码需为 6–64 位，不能包含空格或中文，请重新填写。",
}
DOWNLOAD_PREFIXES = ("http_", "download_", "authentication_", "redirect_", "image_fetch", "registry_",
                     "invalid_authentication", "all_registry_sources_failed")


def account_module():
    """account.py sits beside this file; hooks run this file directly."""
    folder = str(Path(__file__).resolve().parent)
    if folder not in sys.path:
        sys.path.insert(0, folder)
    import account
    return account


def python_environment(base: Path) -> dict:
    """Use only the pinned pure-Python dependencies shipped inside the package."""
    return {"PYTHONPATH": str(base / "vendor/python"), "PYTHONNOUSERSITE": "1",
            **{flag: "1" for flag in VENDOR_FLAGS}}


def user_message(code: str) -> str:
    if code in MESSAGES:
        return MESSAGES[code]
    if "digest" in code or "mismatch" in code or code.startswith("runtime_"):
        return ("下载的 CloudSaver 官方程序未通过摘要校验，已拒绝使用。请稍后在应用中心重试；"
                "多次失败请到 GitHub 项目反馈。")
    if code.startswith(DOWNLOAD_PREFIXES):
        return ("首次安装需要联网下载 CloudSaver 官方程序（约 70 MB），但 Docker Hub 和备用镜像都无法访问。"
                "请检查 NAS 网络后，在应用中心重新启动 CloudSaver。")
    return f"CloudSaver 操作失败（错误代码：{code}）。请查看应用数据目录 private/lifecycle.log，或到 GitHub 项目反馈。"


def python_binary() -> str:
    """App Center may start hooks with a PATH from which Python cannot resolve sys.executable."""
    import shutil
    for candidate in (sys.executable, shutil.which("python3"), "/usr/bin/python3"):
        if candidate and os.path.isabs(candidate) and os.access(candidate, os.X_OK):
            return candidate
    raise RuntimeError("python_not_found")


def report_failure(code: str) -> None:
    """App Center shows TRIM_TEMP_LOGFILE to the user; never include paths, URLs or secrets."""
    target = os.environ.get("TRIM_TEMP_LOGFILE")
    if not target:
        return
    try:
        with open(target, "w", encoding="utf-8") as stream:
            stream.write(user_message(code) + "\n")
    except OSError:
        pass


def check_layout(var: Path) -> None:
    """Refuse the root-owned layout left by 1.0.1-1.0.3 until it is migrated once by root."""
    if not os.access(var, os.W_OK | os.X_OK):
        raise RuntimeError("legacy_root_layout")
    for name in ("private", "runtime", "bin", "runtime-options.json"):
        path = var / name
        if os.path.lexists(path) and path.lstat().st_uid != os.geteuid():
            raise RuntimeError("legacy_root_layout")


def identity(pid: int) -> dict | None:
    try:
        folder = Path("/proc") / str(pid)
        raw = (folder / "stat").read_text(encoding="utf-8")
        fields = raw[raw.rindex(")") + 2:].split()
        if fields[0] == "Z":
            return None
        command = (folder / "cmdline").read_bytes().split(b"\0")
        return {"pid": pid, "start_ticks": fields[19], "uid": folder.stat().st_uid,
                "command": [part.decode("utf-8") for part in command if part]}
    except (OSError, ValueError, IndexError, UnicodeError):
        return None


def matches(record: dict, base: Path, var: Path, uid: int) -> bool:
    current = identity(record.get("pid", -1))
    return bool(current and current["start_ticks"] == record.get("start_ticks")
                and current["uid"] == uid
                and str(base / "runtime/supervisor.py") in current["command"]
                and str(base) in current["command"] and str(var) in current["command"])


def atomic_json(path: Path, value: dict) -> None:
    temporary = path.with_name(path.name + ".pending")
    with temporary.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(value, stream, sort_keys=True)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    temporary.chmod(0o600)
    os.replace(temporary, path)


def read_record(path: Path) -> dict | None:
    if path.is_symlink():
        raise RuntimeError("unsafe_lifecycle_record")
    if not path.exists():
        return None
    metadata = path.stat()
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.geteuid() or metadata.st_size > 16384:
        raise RuntimeError("unsafe_lifecycle_record")
    return json.loads(path.read_text(encoding="utf-8"))


def reachable(port: int) -> bool:
    with socket.socket() as connection:
        connection.settimeout(0.5)
        return connection.connect_ex(("127.0.0.1", port)) == 0


def owns_port(pid: int, port: int) -> bool:
    inodes = set()
    try:
        for descriptor in (Path("/proc") / str(pid) / "fd").iterdir():
            try:
                value = os.readlink(descriptor)
                if value.startswith("socket:["):
                    inodes.add(value[8:-1])
            except OSError:
                continue
        listeners = []
        for table in ("tcp", "tcp6"):
            for line in (Path("/proc/net") / table).read_text(encoding="ascii").splitlines()[1:]:
                fields = line.split()
                if fields[3] == "0A" and int(fields[1].split(":")[1], 16) == port:
                    listeners.append(fields[9])
        return bool(listeners) and all(inode in inodes for inode in listeners)
    except (OSError, ValueError, IndexError):
        return False


@contextmanager
def locked(var: Path):
    import fcntl
    folder = var / "private"
    if folder.is_symlink():
        raise RuntimeError("unsafe_private_directory")
    folder.mkdir(mode=0o700, exist_ok=True)
    if not folder.is_dir() or folder.stat().st_uid != os.geteuid():
        raise RuntimeError("unsafe_private_directory")
    folder.chmod(0o700)
    descriptor = os.open(folder / "lifecycle.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield folder / "service.json"


def start(base: Path, var: Path, account, record_path: Path, port: int, backend_port: int) -> None:
    pending = record_path.with_name(record_path.name + ".pending")
    if pending.exists() or pending.is_symlink():
        raise RuntimeError("unfinished_lifecycle_record_transaction")
    old = read_record(record_path)
    if old and matches(old, base, var, account.pw_uid):
        if reachable(port) and owns_port(old["pid"], port):
            return
        raise RuntimeError("existing_service_unhealthy_stop_before_restart")
    if old and identity(old.get("pid", -1)):
        raise RuntimeError("recorded_process_identity_changed")
    if old:
        # A dead supervisor alone does not prove its descendants stopped.
        stop(base, var, account, record_path)
    if reachable(port) or reachable(backend_port):
        raise RuntimeError("application_port_in_use")
    sys.path.insert(0, str(base / "tools"))
    from setup_runtime import setup, read_options
    setup(base, var, account.pw_name)
    options = read_options(var)
    receipt = var / "run/shutdown.json"
    if receipt.is_symlink():
        raise RuntimeError("unsafe_shutdown_receipt")
    if receipt.exists():
        receipt.unlink()
    environment = os.environ.copy()
    # fnOS keeps wizard values (including the login password) in hook environments.
    for key in account_module().wizard_environment_keys(environment):
        environment.pop(key)
    environment.update(HOME=str(var / "home"), USER=account.pw_name, LOGNAME=account.pw_name,
                       TMPDIR=str(var / "tmp"), PATH=str(var / "bin") + ":/usr/bin:/bin",
                       **python_environment(base))
    python = python_binary()
    command = [python, "-u", str(base / "runtime/supervisor.py"), "--base", str(base),
               "--var", str(var), "--port", str(port), "--backend-port", str(backend_port),
               "--node-env", options["node_env"]]
    log = var / "private/lifecycle.log"
    if log.is_symlink():
        raise RuntimeError("unsafe_lifecycle_log")
    gate = "import os,sys\nif os.read(0,1)!=b'1': raise SystemExit(1)\nos.execv(sys.argv[1],sys.argv[1:])\n"
    with log.open("ab") as output:
        log.chmod(0o600)
        # The child cannot execute application code until its durable identity
        # record is published. Parent failure closes the pipe and denies start.
        process = subprocess.Popen([python, "-c", gate, *command], cwd=var,
                                   env=environment, stdin=subprocess.PIPE,
                                   stdout=output, stderr=output, start_new_session=True)
    try:
        current = identity(process.pid)
        if current is None:
            raise RuntimeError("service_exited_during_spawn")
        record = {"pid": process.pid, "start_ticks": current["start_ticks"], "uid": account.pw_uid,
                  "port": port, "backend_port": backend_port}
        atomic_json(record_path, record)
    except BaseException:
        process.stdin.close()
        process.wait(timeout=10)
        raise
    process.stdin.write(b"1")
    process.stdin.flush()
    process.stdin.close()
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("service_start_failed_check_private_log")
        if matches(record, base, var, account.pw_uid) and reachable(port) and owns_port(record["pid"], port):
            return
        time.sleep(0.5)
    stop(base, var, account, record_path)
    raise RuntimeError("service_start_timed_out")


def stop(base: Path, var: Path, account, record_path: Path) -> None:
    record = read_record(record_path)
    if record is None:
        pending = record_path.with_name(record_path.name + ".pending")
        if pending.exists() or pending.is_symlink():
            raise RuntimeError("unfinished_lifecycle_record_transaction")
        return
    if matches(record, base, var, account.pw_uid):
        os.kill(record["pid"], signal.SIGTERM)
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline and matches(record, base, var, account.pw_uid):
            time.sleep(0.25)
        if matches(record, base, var, account.pw_uid):
            raise RuntimeError("service_still_stopping_no_forced_kill")
    elif identity(record.get("pid", -1)):
        raise RuntimeError("recorded_process_identity_changed")
    receipt = var / "run/shutdown.json"
    if receipt.is_symlink() or not receipt.is_file() or receipt.stat().st_size > 16384:
        raise RuntimeError("shutdown_receipt_missing")
    result = json.loads(receipt.read_text(encoding="utf-8"))
    if not result.get("clean") or result.get("supervisor_pid") != record["pid"]:
        raise RuntimeError("shutdown_not_confirmed")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "stop", "status", "prepare", "upgrade", "account"))
    parser.add_argument("--base", type=Path, default=os.environ.get("TRIM_APPDEST"))
    parser.add_argument("--var", type=Path, default=os.environ.get("TRIM_PKGVAR"))
    parser.add_argument("--user", default=os.environ.get("TRIM_USERNAME", "CloudSaver"))
    parser.add_argument("--port", type=int)
    parser.add_argument("--backend-port", type=int)
    args = parser.parse_args(argv)
    try:
        if sys.version_info < (3, 11):
            raise RuntimeError("python_too_old")
        if args.base is None or args.var is None or not args.user:
            raise RuntimeError("invalid_lifecycle_context")
        if args.port is None:
            value = os.environ.get("TRIM_SERVICE_PORT") or "8008"
            if not value.isdecimal():
                raise RuntimeError("invalid_service_port")
            args.port = int(value)
        if args.backend_port is None:
            # The web port is App Center's service_port; the loopback backend sits 10001 above it.
            args.backend_port = args.port + 10001
        if not (1024 <= args.port <= 55000):
            raise RuntimeError("invalid_service_port")
        import pwd
        account = pwd.getpwuid(os.geteuid())
        if os.geteuid() == 0 or account.pw_name != args.user:
            raise RuntimeError("application_user_required")
        base, var = args.base.resolve(strict=True), args.var.resolve(strict=True)
        if not base.is_dir() or not var.is_dir():
            raise RuntimeError("invalid_application_paths")
        check_layout(var)
        with locked(var) as record_path:
            if args.action == "status":
                record = read_record(record_path)
                return 0 if record and matches(record, base, var, account.pw_uid) and reachable(record["port"]) and owns_port(record["pid"], record["port"]) else 3
            if args.action == "stop":
                stop(base, var, account, record_path)
            elif args.action == "account":
                # install_callback / config_callback: the running service applies it (see supervisor.py).
                account_module().save_request(var, os.environ)
            elif args.action in ("prepare", "upgrade"):
                sys.path.insert(0, str(base / "tools"))
                from setup_runtime import setup
                if args.action == "upgrade" and (var / "runtime-options.json").exists():
                    # Verified private checkpoint of data/config before new code touches them.
                    from snapshot_state import snapshot_locked
                    snapshot_locked(var)
                setup(base, var, args.user)
            else:
                start(base, var, account, record_path, args.port, args.backend_port)
        return 0
    except Exception as exc:
        if args.action == "status":
            # App Center polls status; an unreadable state means "not running", not a user-facing error.
            return 3
        code = getattr(exc, "code", None)
        if not isinstance(code, str):
            text = str(exc)
            safe = isinstance(exc, (RuntimeError, ValueError)) and re.fullmatch(r"[a-z0-9_]{3,80}", text)
            code = text if safe else type(exc).__name__
        print(json.dumps({"ok": False, "error": code}))
        # Diagnostic detail goes only to App Center's per-app log (stderr), never to the user dialog.
        import traceback
        traceback.print_exc(limit=6, file=sys.stderr)
        report_failure(code)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
