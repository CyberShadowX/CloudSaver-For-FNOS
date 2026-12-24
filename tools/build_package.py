"""Build the signed native FPKs (x86 and arm) from an explicit, configuration-free allowlist.

The package runs as the dedicated fnOS package user (``run-as=package``). Its only
third-party Python code is the pinned pure-Python stack listed in
``vendor/python-wheels.json``; every archive is verified by SHA-256 before use. The
official CloudSaver program is not redistributed: each FPK only declares the pinned
image for its CPU in ``upstream.json`` and the installing device downloads it.
fnpack's own output is published unchanged because it carries the developer signature.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = (ROOT / "runtime/VERSION").read_text(encoding="ascii").strip()
if not re.fullmatch(r"\d+\.\d+\.\d+", VERSION):
    raise ValueError("Invalid package version")
# Keep the installed identity stable so upgrades retain the existing account and data.
APP_ID = "CloudSaver"
DISPLAY_NAME = "CloudSaver"
PACKAGE_BASENAME = "CloudSaver"
SERVICE_PORT = "8008"  # backend = service port + 10001 (18009), see runtime/lifecycle.py
OS_MIN_VERSION = "1.2.1202"
# Official fnpack 1.3.4 downloads (https://static2.fnnas.com/fnpack/), the first release with signing.
FNPACK_SHA256 = {
    "26c2b71a39c6dd27f466caac9798976d9e20e415e379087f7dbda6f28dd60dea": "fnpack-1.3.4-windows-amd64",
    "f1c8579c161b4dea79cbe193343a32a52b238a77312c73ade7672880408a0269": "fnpack-1.3.4-linux-amd64",
}
SOURCES = (
    "runtime/supervisor.py", "runtime/loopback.cjs", "runtime/branding.js", "runtime/lifecycle.py",
    "runtime/VERSION", "runtime/channels.cjs", "runtime/channel_links.cjs",
    "runtime/channel_assets.py", "runtime/channel_view.mjs", "runtime/channel_view.css",
    "runtime/telegram_gateway.py", "runtime/telegram_account.py", "runtime/telegram_reader.py",
    "runtime/telegram_web.py", "runtime/telegram_screen.py",
    "web-companion/compose.yaml", "web-companion/compose.local.yaml",
    "web-companion/setup_local.py", "web-companion/README.md",
    "web-companion/extension/manifest.json", "web-companion/extension/worker.js",
    "web-companion/extension/login.js", "web-companion/extension/nacl-fast.min.js",
    "web-companion/extension/TWEETNACL-LICENSE.txt",
    "web-companion/extension/reader.js", "web-companion/extension/connect.html",
    "web-companion/extension/connect.css", "web-companion/extension/connect.js",
    "runtime/telegram_bridge.cjs", "runtime/telegram_ui.mjs", "runtime/telegram_ui.css",
    "runtime/account.py", "runtime/account.cjs",
    "tools/setup_runtime.py", "tools/fetch_image.py", "tools/extract_runtime.py",
    "tools/config_integrity.py", "tools/snapshot_state.py", "LICENSE",
    "docs/USER_GUIDE.md", "THIRD_PARTY_NOTICES.md",
)
PLATFORMS = ("x86", "arm")
# Same rules as runtime/account.py, enforced first by the App Center form.
USERNAME_PATTERN = r"^[A-Za-z0-9_.@-]{3,20}$"
PASSWORD_PATTERN = r"^[\x21-\x7e]{6,64}$"
WHEEL_MANIFEST = "vendor/python-wheels.json"
VENDOR_PREFIX = "vendor/python/"
LIFECYCLE = '"${TRIM_APPDEST}/runtime/lifecycle.py"'
PROJECT_URL = "https://github.com/CyberShadowX/CloudSaver-For-FNOS"
NETWORK_NOTICE = (
    "搜索资源需要 NAS 能访问 Telegram。国内网络请自备 VPN 或代理（翻墙工具）和可用线路。"
    f"详见 GitHub {PROJECT_URL}"
)
DESCRIPTION = (
    f"CloudSaver 网盘搜索与转存。{NETWORK_NOTICE} "
    "仅给手机或电脑开 VPN，NAS 仍可能连不上。支持链接解析，"
    "可转存到 115 网盘、夸克网盘、天翼网盘、123 云盘等。"
    "首次安装联网获取官方程序，无需注册码。"
    "公开搜索无需 Docker。Telegram Web 登录另需浏览器容器。"
)
CHANGELOG = (
    f"{NETWORK_NOTICE} "
    "每个频道先读最多 40 条原帖，点「加载更多」查看早期内容。"
    "同帖网盘与普通外链合为一张图文卡片，外链收在「附加链接」。"
    "无公开预览的频道可选用 Telegram Web，支持手机号或扫码登录。请同步更新配套浏览器。"
    "保留原配置，无需注册码。升级后请刷新最新资源。"
)
INSTALL_WIZARD = [
    {"stepTitle": "设置登录账号", "items": [
        {"type": "tips", "helpText": NETWORK_NOTICE},
        {"type": "tips", "helpText":
         "CloudSaver 不需要注册码。请设置打开 CloudSaver 时使用的管理员用户名和密码，"
         "之后可随时在「应用中心 → CloudSaver → 设置」中修改。"},
        {"type": "text", "field": "wizard_username", "label": "登录用户名", "initValue": "admin",
         "rules": [{"required": True, "message": "请输入登录用户名"},
                   {"pattern": USERNAME_PATTERN, "message": "3–20 位英文字母、数字或 _ . @ -"}]},
        {"type": "password", "field": "wizard_password", "label": "登录密码",
         "rules": [{"required": True, "message": "请输入登录密码"},
                   {"pattern": PASSWORD_PATTERN, "message": "6–64 位，不能包含空格或中文"}]},
    ]},
    {"stepTitle": "安装说明", "items": [
        {"type": "tips", "helpText":
         "首次安装需要联网获取 CloudSaver 0.9.3 官方程序（约 70 MB）：自动选用最快的下载源（Docker Hub 或国内镜像），"
         "内容按固定摘要逐层校验，通常 1–3 分钟。默认网页端口 8008。安装包不含任何个人频道、账号或网盘配置。"},
        {"type": "tips", "helpText":
         "安装后进入「搜索频道」，点击「网络检测后批量检测」，确认 Telegram/t.me 检测通过。"},
    ]},
]
CONFIG_WIZARD = [
    {"stepTitle": "重设登录账号", "items": [
        {"type": "tips", "helpText":
         "提交后立即生效，无需重启。填写管理员用户名和新密码即可重设密码；"
         "只有一个管理员时，填写新的用户名会同时修改用户名。"},
        {"type": "text", "field": "wizard_username", "label": "登录用户名",
         "rules": [{"required": True, "message": "请输入登录用户名"},
                   {"pattern": USERNAME_PATTERN, "message": "3–20 位英文字母、数字或 _ . @ -"}]},
        {"type": "password", "field": "wizard_password", "label": "新密码",
         "rules": [{"required": True, "message": "请输入新密码"},
                   {"pattern": PASSWORD_PATTERN, "message": "6–64 位，不能包含空格或中文"}]},
    ]},
]
LEGACY_MESSAGE = ("检测到 CloudSaver 1.0.3 及更早版本留下的 root 目录，需先在 NAS 上以管理员身份执行一次迁移，"
                  "再安装本版本。迁移命令见 https://github.com/CyberShadowX/CloudSaver-For-FNOS#从-103-及更早版本升级")
PYTHON_MESSAGE = "CloudSaver 需要系统自带的 Python 3.11 或更高版本，请先升级飞牛 fnOS。"


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def reject_links(path: Path) -> None:
    for part in (path, *path.parents):
        if part.is_symlink() or (hasattr(part, "is_junction") and part.is_junction()):
            raise ValueError("Build paths must not traverse links")


def save(path: Path, content: str | bytes | dict | list) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, (dict, list)):
        content = json.dumps(content, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    if isinstance(content, str):
        content = content.replace("\r\n", "\n").encode("utf-8")
    path.write_bytes(content)


def tar_bytes(files: dict[str, bytes], *, compressed: bool) -> bytes:
    """Deterministic archive writer, used by tests to model fnpack output."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        directories = set()
        for name in files:
            directories.update(str(parent) for parent in PurePosixPath(name).parents if str(parent) != ".")
        for name in sorted(directories):
            member = tarfile.TarInfo(name + "/")
            member.type = tarfile.DIRTYPE
            member.mode = 0o755
            archive.addfile(member)
        for name, content in sorted(files.items()):
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts:
                raise ValueError("Unsafe FPK archive member")
            member = tarfile.TarInfo(name)
            member.size = len(content)
            member.mode = 0o755 if name.startswith("cmd/") else 0o644
            archive.addfile(member, io.BytesIO(content))
    return gzip.compress(raw.getvalue(), compresslevel=9, mtime=0) if compressed else raw.getvalue()


def archive_files(content: bytes) -> dict[str, bytes]:
    result = {}
    with tarfile.open(fileobj=io.BytesIO(content), mode="r:*") as archive:
        for member in archive.getmembers():
            name = member.name.removeprefix("./")
            if member.isdir():
                continue
            if not member.isfile() or name in result:
                raise ValueError("Unsupported or duplicate FPK member")
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts:
                raise ValueError("Unsafe FPK archive member")
            result[name] = archive.extractfile(member).read()
    return result


def wheel_manifest() -> list[dict]:
    document = json.loads((ROOT / WHEEL_MANIFEST).read_text(encoding="utf-8"))
    wheels = document["wheels"]
    for item in wheels:
        if (not re.fullmatch(r"[A-Za-z0-9_.]+-[0-9][A-Za-z0-9_.]*-py3-none-any\.whl", item["file"])
                or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"])
                or not item["url"].startswith("https://files.pythonhosted.org/packages/")
                or not item["url"].endswith("/" + item["file"])):
            raise ValueError("Invalid pinned wheel declaration")
    return wheels


def obtain_wheel(item: dict, cache: Path, *, opener=urllib.request.urlopen) -> bytes:
    """Return verified wheel bytes from the cache, downloading once if missing."""
    path = cache / item["file"]
    reject_links(path)
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with opener(item["url"], timeout=60) as response:
            raw = response.read(64 * 1024 * 1024 + 1)
        if hashlib.sha256(raw).hexdigest() != item["sha256"]:
            raise ValueError("Downloaded wheel digest mismatch: " + item["file"])
        path.write_bytes(raw)
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != item["sha256"] or len(raw) != item["size"]:
        raise ValueError("Cached wheel digest mismatch: " + item["file"])
    return raw


def wheel_payload(raw: bytes) -> dict[str, bytes]:
    files = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        for info in archive.infolist():
            if info.is_dir():
                continue
            path = PurePosixPath(info.filename)
            if path.is_absolute() or ".." in path.parts or "__pycache__" in path.parts:
                raise ValueError("Unsafe wheel member")
            if path.suffix in (".so", ".pyd", ".dll", ".dylib"):
                raise ValueError("Native code is not allowed in vendored wheels")
            files[VENDOR_PREFIX + path.as_posix()] = archive.read(info)
    return files


def source_manifest() -> dict | None:
    item = json.loads((ROOT / WHEEL_MANIFEST).read_text(encoding="utf-8")).get("source")
    if item is not None and (item["file"] != "pyaes-1.6.1.tar.gz" or
            not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]) or
            not re.fullmatch(r"https://files\.pythonhosted\.org/packages/[0-9a-f/]+/pyaes-1\.6\.1\.tar\.gz", item["url"])):
        raise ValueError("Invalid pinned source archive")
    return item


def source_payload(raw: bytes) -> dict[str, bytes]:
    # PyPI only publishes a source tarball here. Never execute setup.py.
    archive = archive_files(raw)
    names = ("__init__.py", "aes.py", "blockfeeder.py", "util.py")
    files = {VENDOR_PREFIX + "pyaes/" + name: archive["pyaes-1.6.1/pyaes/" + name] for name in names}
    files[VENDOR_PREFIX + "pyaes/LICENSE.txt"] = archive["pyaes-1.6.1/LICENSE.txt"]
    return files


def vendored_files(cache: Path) -> dict[str, bytes]:
    files = {}
    source = source_manifest()
    if source:
        files.update(source_payload(obtain_wheel(source, cache)))
    for item in wheel_manifest():
        for name, content in wheel_payload(obtain_wheel(item, cache)).items():
            if name in files:
                raise ValueError("Vendored wheels overlap: " + name)
            files[name] = content
    return files


def hooks() -> dict[str, str]:
    python_check = (
        "if ! command -v python3 >/dev/null 2>&1 || "
        "! python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 11))'; then\n"
        f"  echo '{PYTHON_MESSAGE}' > \"${{TRIM_TEMP_LOGFILE:-/dev/null}}\"\n  exit 1\nfi\n")
    run = "#!/bin/sh\nset -eu\numask 077\nexec python3 " + LIFECYCLE + " ACTION\n"
    install = ("#!/bin/sh\nset -eu\numask 077\npython3 " + LIFECYCLE + " prepare\n"
               "exec python3 " + LIFECYCLE + " account\n")
    # upgrade_init runs before the new program replaces the old one, so it must not
    # call into TRIM_APPDEST. It only refuses the un-migrated 1.0.1-1.0.3 root layout.
    upgrade_init = (
        "#!/bin/sh\nset -u\n" + python_check
        + 'var="${TRIM_PKGVAR:-}"\nme=$(id -u)\nlegacy=0\n'
        + '{ [ -n "$var" ] && [ -w "$var" ] && [ -x "$var" ]; } || legacy=1\n'
        + "for name in private runtime bin runtime-options.json; do\n"
        + '  if [ -e "$var/$name" ] || [ -L "$var/$name" ]; then\n'
        + '    [ "$(stat -c %u "$var/$name" 2>/dev/null)" = "$me" ] || legacy=1\n  fi\ndone\n'
        + 'if [ "$legacy" = 1 ]; then\n'
        + f"  echo '{LEGACY_MESSAGE}' > \"${{TRIM_TEMP_LOGFILE:-/dev/null}}\"\n  exit 1\nfi\nexit 0\n")
    return {
        "main": run.replace("ACTION", '"$@"'),
        "install_init": "#!/bin/sh\nset -u\n" + python_check + "exit 0\n",
        "install_callback": install,
        "upgrade_init": upgrade_init,
        "upgrade_callback": run.replace("ACTION", "upgrade"),
        "uninstall_init": run.replace("ACTION", "stop"),
        "uninstall_callback": "#!/bin/sh\nexit 0\n",
        "config_init": "#!/bin/sh\nexit 0\n",
        "config_callback": run.replace("ACTION", "account"),
    }


def platform_metadata(platform: str) -> dict:
    """Flatten upstream.json for one fnOS platform; this is what the package installs."""
    document = json.loads((ROOT / "upstream.json").read_text(encoding="utf-8"))
    selected = document.get("platforms", {}).get(platform)
    if platform not in PLATFORMS or not isinstance(selected, dict):
        raise ValueError("Unsupported fnOS platform: " + platform)
    metadata = {key: value for key, value in document.items() if key != "platforms"}
    metadata.update(selected)
    metadata.update(platform=platform, upstream_program_bundled_in_fpk=False)
    for field in ("architecture", "image_id", "loader"):
        if field not in metadata:
            raise ValueError("upstream.json is missing " + field + " for " + platform)
    return metadata


def stage_package(stage: Path, wheel_cache: Path, platform: str = "x86") -> dict[str, bytes]:
    """Write the fnpack project and return the exact expected app payload."""
    metadata = platform_metadata(platform)
    payload = {"upstream.json": (json.dumps(metadata, ensure_ascii=False, sort_keys=True, indent=2)
                                 + "\n").encode("utf-8")}
    for relative in SOURCES:
        source = ROOT / relative
        reject_links(source)
        if not source.is_file():
            raise ValueError("Required package source is missing: " + relative)
        payload[relative] = source.read_bytes()
    for name in ("icon_64.png", "icon_256.png"):
        source = ROOT / "assets" / name
        reject_links(source)
        payload["ui/images/" + name] = source.read_bytes()
    payload["ui/config"] = (json.dumps({".url": {APP_ID + ".Application": {
        "title": DISPLAY_NAME, "icon": "images/icon_{0}.png", "type": "url", "protocol": "http",
        "port": SERVICE_PORT, "url": "/", "allUsers": False, "control": {"accessPerm": "readonly"}}}},
        ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")
    payload.update(vendored_files(wheel_cache))
    for name, content in payload.items():
        save(stage / "app" / name, content)
    save(stage / "ICON.PNG", (ROOT / "assets/icon_64.png").read_bytes())
    save(stage / "ICON_256.PNG", (ROOT / "assets/icon_256.png").read_bytes())
    save(stage / "LICENSE", (ROOT / "LICENSE").read_bytes())
    manifest = {"appname": APP_ID, "version": VERSION, "display_name": DISPLAY_NAME,
                "desc": DESCRIPTION, "platform": platform, "source": "thirdparty",
                "maintainer": "CyberShadowX", "distributor": "CyberShadowX",
                "maintainer_url": PROJECT_URL,
                "os_min_version": OS_MIN_VERSION, "ctl_stop": "true", "desktop_uidir": "ui",
                "desktop_applaunchname": APP_ID + ".Application", "service_port": SERVICE_PORT,
                "checkport": "true", "disable_authorization_path": "true", "changelog": CHANGELOG}
    save(stage / "manifest", "".join(key + "=" + value + "\n" for key, value in manifest.items()))
    save(stage / "config/privilege", {"defaults": {"run-as": "package"}, "username": APP_ID, "groupname": APP_ID})
    save(stage / "config/resource", {})
    save(stage / "wizard/install", INSTALL_WIZARD)
    save(stage / "wizard/config", CONFIG_WIZARD)
    for name, script in hooks().items():
        save(stage / "cmd" / name, script)
    return payload


def verify_fpk(path: Path, expected_payload: dict[str, bytes], *, signed: bool) -> dict:
    """Check fnpack's unmodified output against the staged allowlist and signature files."""
    outer = archive_files(path.read_bytes())
    signature_files = {"META-INF/signature.json", "META-INF/checksums.json", "META-INF/developer.crt"}
    expected_outer = {"manifest", "app.tgz", "ICON.PNG", "ICON_256.PNG", "LICENSE",
                      "config/privilege", "config/resource", "wizard/install", "wizard/config"}
    expected_outer |= {"cmd/" + name for name in hooks()}
    present_signature = set(outer) & signature_files
    if signed and present_signature != signature_files:
        raise ValueError("Signed FPK is missing fnpack signature files")
    if not signed and present_signature:
        raise ValueError("Unsigned FPK unexpectedly contains signature files")
    if set(outer) - signature_files != expected_outer:
        raise ValueError("FPK outer archive differs from its allowlist")
    application = archive_files(outer["app.tgz"])
    for metadata in ("config/privilege", "config/resource"):
        if application.pop(metadata, outer[metadata]) != outer[metadata]:
            raise ValueError("fnpack platform configuration copies differ")
    if application != expected_payload:
        raise ValueError("FPK application differs from its explicit source allowlist")
    if json.loads(outer["config/privilege"])["defaults"]["run-as"] != "package":
        raise ValueError("Package must run as the dedicated package user")
    manifest = outer["manifest"].decode("utf-8").replace("\r", "")
    match = re.search(r"(?m)^checksum\s*=\s*([0-9a-f]{32})\s*$", manifest)
    if not match or hashlib.md5(outer["app.tgz"]).hexdigest() != match[1]:
        raise ValueError("fnpack checksum verification failed")
    gzip.decompress(path.read_bytes())  # App Center requires a gzip outer archive.
    platform = re.search(r"(?m)^platform\s*=\s*(\S+)\s*$", manifest)
    metadata = json.loads(application["upstream.json"])
    if not platform or platform[1] != metadata["platform"] or metadata["upstream_program_bundled_in_fpk"]:
        raise ValueError("FPK platform declaration is inconsistent")
    return {"file": path.name, "version": VERSION, "platform": metadata["platform"],
            "size": path.stat().st_size, "sha256": digest(path), "signed": signed, "run_as": "package",
            "official_program_bundled": False, "official_image_id": metadata["image_id"],
            "personal_configuration_bundled": False,
            "vendored_source": source_manifest(),
            "vendored_wheels": [{key: item[key] for key in ("name", "version", "license", "sha256")}
                                for item in wheel_manifest()],
            "files": [{"path": name, "size": len(value), "sha256": hashlib.sha256(value).hexdigest()}
                      for name, value in sorted(application.items())
                      if not name.startswith(VENDOR_PREFIX)]}


def build(fnpack: Path, output: Path, *, key: Path | None = None, cert: Path | None = None,
          nosign: bool = False, wheel_cache: Path | None = None, platforms=PLATFORMS) -> dict:
    if nosign and (key or cert):
        raise ValueError("Signing material given together with --nosign")
    if not platforms or any(item not in PLATFORMS for item in platforms) or len(set(platforms)) != len(platforms):
        raise ValueError("Unsupported platform selection")
    fnpack, output = fnpack.absolute(), output.absolute()
    reject_links(fnpack); reject_links(output)
    if digest(fnpack) not in FNPACK_SHA256:
        raise ValueError("The fnpack binary differs from the pinned 1.3.4 release")
    output.mkdir(parents=True, exist_ok=True)
    suffix = "" if not nosign else "-unsigned-test"
    finals = {item: output / f"{PACKAGE_BASENAME}-{VERSION}-{item}{suffix}.fpk" for item in platforms}
    if any(path.exists() for path in finals.values()):
        raise ValueError("Refusing to overwrite an existing release artifact")
    work = ROOT / "build"
    work.mkdir(exist_ok=True)
    reject_links(work)
    packages = []
    for item in platforms:
        stage = Path(tempfile.mkdtemp(prefix=f"native-fpk-{item}-", dir=work))
        payload = stage_package(stage, (wheel_cache or ROOT / "work/wheels").absolute(), item)
        command = [str(fnpack), "build", "--directory", str(stage)]
        if nosign:
            command.append("--nosign")
        else:
            for flag, value in (("--key", key), ("--cert", cert)):
                if value is not None:
                    command += [flag, str(Path(value).absolute())]
        subprocess.run(command, cwd=stage, check=True)
        generated = stage / (APP_ID + ".fpk")
        inventory = verify_fpk(generated, payload, signed=not nosign)
        final = finals[item]
        inventory["file"] = final.name
        with generated.open("rb") as source, final.open("xb") as target:
            while block := source.read(1024 * 1024):
                target.write(block)
        if digest(final) != inventory["sha256"]:
            raise ValueError("Published FPK differs from the verified build output")
        packages.append(inventory)
    result = {"version": VERSION, "packages": packages}
    save(output / "build-inventory.json", result)
    save(output / "SHA256SUMS.txt", "".join(item["sha256"] + "  " + item["file"] + "\n" for item in packages))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fnpack", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--key", type=Path, help="developer private key (default: fnpack's imported key)")
    parser.add_argument("--cert", type=Path, help="developer certificate (default: fnpack's imported certificate)")
    parser.add_argument("--nosign", action="store_true", help="local testing only; cannot be published")
    parser.add_argument("--wheel-cache", type=Path, help="directory caching the pinned wheels")
    parser.add_argument("--platform", action="append", choices=PLATFORMS,
                        help="build only this fnOS platform (repeatable; default: x86 and arm)")
    arguments = parser.parse_args()
    result = build(arguments.fnpack, arguments.output, key=arguments.key, cert=arguments.cert,
                   nosign=arguments.nosign, wheel_cache=arguments.wheel_cache,
                   platforms=tuple(arguments.platform or PLATFORMS))
    print(json.dumps([{key: value for key, value in item.items() if key not in ("files", "vendored_wheels")}
                      for item in result["packages"]], indent=2))
