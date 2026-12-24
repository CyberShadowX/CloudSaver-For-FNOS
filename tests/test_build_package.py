"""Check the signed, package-user FPK contract consumed by fnOS App Center."""
from pathlib import Path
import hashlib
import io
import json
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import build_package


def synthetic_wheel(files: dict[str, bytes]) -> bytes:
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return raw.getvalue()


class FpkFormatTests(unittest.TestCase):
    def test_github_network_requirements_are_visible_before_installation(self):
        for name in ("README.md", "RELEASE_NOTES.md", "docs/USER_GUIDE.md",
                     "docs/VALIDATION.md", "web-companion/README.md"):
            with self.subTest(name=name):
                intro = (build_package.ROOT / name).read_text(encoding="utf-8")[:650]
                for word in ("NAS", "Telegram", "自备", "VPN", "翻墙"):
                    self.assertIn(word, intro)
                for project in ("v2rayN-For-FNOS", "Clash-Verge-For-FNOS"):
                    self.assertIn("(https://github.com/CyberShadowX/" + project + ")", intro)

    def setUp(self):
        work = Path(__file__).resolve().parents[1] / "work"
        work.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="fpk-build-", dir=work)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def project(self):
        root = self.root / "project"
        for name in build_package.SOURCES:
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            if name == "runtime/VERSION":
                path.write_bytes((build_package.ROOT / name).read_bytes())
            else:
                path.write_text("Synthetic packaged source: " + name + "\n", encoding="utf-8")
        (root / "assets").mkdir()
        for size in (64, 256):
            (root / "assets" / f"icon_{size}.png").write_bytes(f"synthetic-png-{size}".encode())
        wheel = synthetic_wheel({"demo/__init__.py": b"VALUE = 1\n",
                                 "demo-1.0.dist-info/licenses/LICENSE": b"Synthetic license\n"})
        cache = self.root / "wheels"
        cache.mkdir()
        (cache / "demo-1.0-py3-none-any.whl").write_bytes(wheel)
        declaration = {"wheels": [{
            "name": "demo", "version": "1.0", "license": "MIT", "file": "demo-1.0-py3-none-any.whl",
            "url": "https://files.pythonhosted.org/packages/py3/d/demo/demo-1.0-py3-none-any.whl",
            "sha256": hashlib.sha256(wheel).hexdigest(), "size": len(wheel)}]}
        (root / "vendor").mkdir()
        (root / "vendor/python-wheels.json").write_text(json.dumps(declaration), encoding="utf-8")
        fnpack = root / "fnpack.exe"
        fnpack.write_bytes(b"synthetic fnpack executable")
        platforms = {}
        for platform, architecture, loader in (("x86", "amd64", "lib/ld-musl-x86_64.so.1"),
                                               ("arm", "arm64", "lib/ld-musl-aarch64.so.1")):
            platforms[platform] = {"architecture": architecture, "image_id": "sha256:" + architecture[0] * 64,
                                   "loader": loader}
        (root / "upstream.json").write_text(json.dumps({
            "application": "CloudSaver", "version": "0.9.3", "repository": "jiangrui1994/cloudsaver",
            "manifest_digest": "sha256:" + "c" * 64, "platforms": platforms}), encoding="utf-8")
        return root, cache, fnpack

    def fake_fnpack(self, expected_flags):
        def run(arguments, *, cwd, check):
            self.assertTrue(check)
            self.assertEqual(arguments[1:4], ["build", "--directory", str(cwd)])
            self.assertEqual(arguments[4:], expected_flags)
            stage = Path(cwd)
            payload = {path.relative_to(stage / "app").as_posix(): path.read_bytes()
                       for path in (stage / "app").rglob("*") if path.is_file()}
            outer = {path.relative_to(stage).as_posix(): path.read_bytes()
                     for path in stage.rglob("*")
                     if path.is_file() and "app" not in path.relative_to(stage).parts}
            for name in ("config/privilege", "config/resource"):
                payload[name] = outer[name]
            outer["app.tgz"] = build_package.tar_bytes(payload, compressed=True)
            outer["manifest"] += ("checksum=" + hashlib.md5(outer["app.tgz"]).hexdigest() + "\n").encode()
            if "--nosign" not in expected_flags:
                for name in ("signature.json", "checksums.json", "developer.crt"):
                    outer["META-INF/" + name] = b"synthetic signature material"
            (stage / "CloudSaver.fpk").write_bytes(build_package.tar_bytes(outer, compressed=True))
        return run

    def build(self, *, key=None, cert=None, nosign=False, expected_flags=()):
        root, cache, fnpack = self.project()
        with mock.patch.object(build_package, "ROOT", root), \
                mock.patch.object(build_package, "FNPACK_SHA256",
                                  {hashlib.sha256(fnpack.read_bytes()).hexdigest(): "synthetic"}), \
                mock.patch.object(build_package.subprocess, "run",
                                  side_effect=self.fake_fnpack(list(expected_flags))):
            inventory = build_package.build(fnpack, root / "output", key=key, cert=cert, nosign=nosign,
                                            wheel_cache=cache)
        return root, inventory

    def test_signed_package_runs_as_package_user_with_vendored_python(self):
        key, cert = self.root / "developer.key", self.root / "developer.crt"
        root, result = self.build(key=key, cert=cert,
                                  expected_flags=["--key", str(key.absolute()), "--cert", str(cert.absolute())])
        self.assertEqual([item["platform"] for item in result["packages"]], ["x86", "arm"])
        sums = (root / "output/SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(sums), 2)
        for inventory, architecture, loader in zip(result["packages"], ("amd64", "arm64"),
                                                   ("lib/ld-musl-x86_64.so.1", "lib/ld-musl-aarch64.so.1")):
            outer = self.check_package(root, inventory)
            payload = build_package.archive_files(outer["app.tgz"])
            installed = json.loads(payload["upstream.json"])
            self.assertEqual(installed["architecture"], architecture)
            self.assertEqual(installed["loader"], loader)
            self.assertFalse(installed["upstream_program_bundled_in_fpk"])
            self.assertNotIn("platforms", installed)
            self.assertEqual(inventory["official_image_id"], installed["image_id"])
            self.assertFalse(inventory["official_program_bundled"])
            self.assertFalse(any(name.startswith("official/") or name.endswith(".tar") for name in payload))

    def check_package(self, root, inventory):
        platform = inventory["platform"]
        package_name = f"CloudSaver-{build_package.VERSION}-{platform}.fpk"
        self.assertEqual(inventory["file"], package_name)
        self.assertTrue(inventory["signed"])
        self.assertEqual(inventory["run_as"], "package")
        outer = build_package.archive_files((root / "output" / package_name).read_bytes())
        self.assertIn("META-INF/signature.json", outer)
        manifest = dict(line.split("=", 1) for line in outer["manifest"].decode().splitlines())
        self.assertEqual(manifest["appname"], "CloudSaver")
        self.assertEqual(manifest["platform"], platform)
        tips = [item["helpText"] for step in json.loads(outer["wizard/install"])
                for item in step["items"] if item.get("type") == "tips"]
        for text in (manifest["desc"], manifest["changelog"], " ".join(tips)):
            for word in ("NAS", "Telegram", "自备", "VPN", "翻墙"):
                self.assertIn(word, text[:100])
            self.assertIn("https://github.com/CyberShadowX/CloudSaver-For-FNOS", text)
            self.assertNotRegex(text.lower(), "clash|v2ray|系统设置 → 代理设置")
        self.assertNotIn("230713", manifest["desc"])
        self.assertIn("注册码", manifest["changelog"])
        self.assertIn("无公开预览", manifest["changelog"])
        self.assertIn("普通外链", manifest["changelog"])
        self.assertIn("图文卡片", manifest["changelog"])
        self.assertIn("扫码登录", manifest["changelog"])
        self.assertIn("Telegram Web", manifest["changelog"])
        self.assertIn("浏览器", manifest["changelog"])
        for message in ("40 条原帖", "加载更多", "附加链接", "GitHub"):
            self.assertIn(message, manifest["changelog"])
        for wizard in ("wizard/install", "wizard/config"):
            fields = {item.get("field"): item for step in json.loads(outer[wizard]) for item in step["items"]}
            self.assertEqual(fields["wizard_username"]["type"], "text")
            self.assertEqual(fields["wizard_password"]["type"], "password")
            for field in ("wizard_username", "wizard_password"):
                self.assertTrue(any(rule.get("required") for rule in fields[field]["rules"]))
        self.assertEqual(manifest["display_name"], "CloudSaver")
        self.assertEqual(manifest["desktop_applaunchname"], "CloudSaver.Application")
        self.assertEqual(manifest["version"], build_package.VERSION)
        self.assertEqual(manifest["os_min_version"], build_package.OS_MIN_VERSION)
        self.assertEqual(manifest["maintainer_url"], "https://github.com/CyberShadowX/CloudSaver-For-FNOS")
        self.assertTrue(manifest["desc"].startswith("CloudSaver "))
        self.assertTrue(manifest["changelog"])
        self.assertEqual(json.loads(outer["config/privilege"]), {
            "defaults": {"run-as": "package"}, "username": "CloudSaver", "groupname": "CloudSaver"})
        payload = build_package.archive_files(outer["app.tgz"])
        self.assertEqual(payload["runtime/VERSION"].decode("ascii").strip(), manifest["version"])
        for module in ("channels.cjs", "channel_links.cjs", "channel_assets.py", "channel_view.mjs", "channel_view.css"):
            self.assertIn("runtime/" + module, payload)
        self.assertEqual(payload["vendor/python/demo/__init__.py"], b"VALUE = 1\n")
        self.assertIn("vendor/python/demo-1.0.dist-info/licenses/LICENSE", payload)
        desktop = json.loads(payload["ui/config"])[".url"]
        self.assertEqual(desktop["CloudSaver.Application"]["title"], "CloudSaver")
        for size, name in ((64, "ICON.PNG"), (256, "ICON_256.PNG")):
            icon = (root / "assets" / f"icon_{size}.png").read_bytes()
            self.assertEqual(outer[name], icon)
            self.assertEqual(payload[f"ui/images/icon_{size}.png"], icon)
        self.assertEqual(inventory["vendored_wheels"][0]["name"], "demo")
        self.assertFalse(any(item["path"].startswith("vendor/") for item in inventory["files"]))
        return outer

    def test_unknown_platform_and_missing_declaration_are_rejected(self):
        root, cache, fnpack = self.project()
        with mock.patch.object(build_package, "ROOT", root), \
                mock.patch.object(build_package, "FNPACK_SHA256",
                                  {hashlib.sha256(fnpack.read_bytes()).hexdigest(): "synthetic"}), \
                mock.patch.object(build_package.subprocess, "run", side_effect=self.fake_fnpack(["--nosign"])):
            with self.assertRaisesRegex(ValueError, "platform"):
                build_package.build(fnpack, root / "output", nosign=True, wheel_cache=cache, platforms=("mips",))
            declaration = json.loads((root / "upstream.json").read_text(encoding="utf-8"))
            del declaration["platforms"]["arm"]["loader"]
            (root / "upstream.json").write_text(json.dumps(declaration), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "loader"):
                build_package.build(fnpack, root / "output", nosign=True, wheel_cache=cache, platforms=("arm",))

    def test_hooks_never_use_root_tools_and_upgrade_init_does_not_touch_old_program(self):
        scripts = build_package.hooks()
        for name, script in scripts.items():
            for forbidden in ("apt-get", "sudo", "chown", "chmod", "setfacl"):
                self.assertNotIn(forbidden, script, name)
        self.assertNotIn("TRIM_APPDEST", scripts["upgrade_init"])
        self.assertIn("runtime-options.json", scripts["upgrade_init"])
        self.assertIn("TRIM_TEMP_LOGFILE", scripts["upgrade_init"])
        self.assertIn("TRIM_TEMP_LOGFILE", scripts["install_init"])
        self.assertIn(" upgrade\n", scripts["upgrade_callback"])
        self.assertIn(" prepare\n", scripts["install_callback"])
        self.assertTrue(scripts["install_callback"].endswith(" account\n"))
        self.assertTrue(scripts["config_callback"].endswith(" account\n"))
        self.assertIn(' "$@"\n', scripts["main"])

    def test_unsigned_test_build_is_named_so_it_cannot_be_mistaken_for_release(self):
        root, result = self.build(nosign=True, expected_flags=["--nosign"])
        for inventory in result["packages"]:
            self.assertFalse(inventory["signed"])
            self.assertTrue(inventory["file"].endswith("-unsigned-test.fpk"))
        with self.assertRaises(ValueError):
            build_package.build(Path("unused"), root, key=Path("k"), nosign=True)

    def test_signed_build_without_signature_files_is_rejected(self):
        root, cache, fnpack = self.project()
        unsigned = self.fake_fnpack(["--nosign"])

        def fnpack_without_signature(arguments, *, cwd, check):
            # Simulates a signing build that silently produced no META-INF files.
            unsigned(arguments + ["--nosign"], cwd=cwd, check=check)

        with mock.patch.object(build_package, "ROOT", root), \
                mock.patch.object(build_package, "FNPACK_SHA256",
                                  {hashlib.sha256(fnpack.read_bytes()).hexdigest(): "synthetic"}), \
                mock.patch.object(build_package.subprocess, "run", side_effect=fnpack_without_signature):
            with self.assertRaisesRegex(ValueError, "signature"):
                build_package.build(fnpack, root / "output", wheel_cache=cache)
        self.assertFalse(list((root / "output").glob("*.fpk")))

    def test_wheel_digest_and_native_code_are_rejected(self):
        item = {"file": "demo-1.0-py3-none-any.whl", "sha256": "0" * 64, "size": 3,
                "url": "https://files.pythonhosted.org/packages/py3/d/demo/demo-1.0-py3-none-any.whl"}
        cache = self.root / "cache"
        cache.mkdir()
        (cache / item["file"]).write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "digest"):
            build_package.obtain_wheel(item, cache)
        with self.assertRaisesRegex(ValueError, "Native"):
            build_package.wheel_payload(synthetic_wheel({"demo/_speedups.so": b"elf"}))
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            build_package.wheel_payload(synthetic_wheel({"../escape.py": b"x"}))

    def test_pinned_wheel_manifest_is_pure_python_with_licenses(self):
        wheels = build_package.wheel_manifest()
        names = {item["name"] for item in wheels}
        self.assertTrue({"aiohttp", "yarl", "multidict", "propcache", "frozenlist", "aiosignal",
                         "attrs", "aiohappyeyeballs", "idna", "typing_extensions", "telethon", "segno",
                         "python_socks", "pyasn1", "rsa"} <= names)
        source = build_package.source_manifest()
        self.assertEqual((source["name"], source["version"], source["license"]), ("pyaes", "1.6.1", "MIT"))
        files = {"pyaes-1.6.1/" + path: b"fixture" for path in
                 ("setup.py", "pyaes/__init__.py", "pyaes/aes.py", "pyaes/blockfeeder.py", "pyaes/util.py",
                  "LICENSE.txt", "pyaes/extra.py")}
        payload = build_package.source_payload(build_package.tar_bytes(files, compressed=True))
        self.assertEqual(set(payload), {"vendor/python/pyaes/" + name for name in
                                         ("__init__.py", "aes.py", "blockfeeder.py", "util.py", "LICENSE.txt")})
        for item in wheels:
            self.assertTrue(item["file"].endswith("-py3-none-any.whl"))
            self.assertTrue(item["license"])


if __name__ == "__main__":
    unittest.main()
