from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import setup_runtime as setup
import build_package as build

spec = importlib.util.spec_from_file_location("native_lifecycle", ROOT / "runtime/lifecycle.py")
lifecycle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lifecycle)


class InstallationTests(unittest.TestCase):
    def setUp(self):
        work = ROOT / "work"
        work.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="installation-", dir=work)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def runtime_fixture(self):
        runtime = self.root / "runtime"
        files = {
            "lib/ld-musl-x86_64.so.1": b"loader", "usr/local/bin/node": b"node",
            "app/dist-final/app.js": b"program", "usr/share/nginx/html/index.html": b"frontend",
            "app/.env.example": b"JWT_SECRET=example-only\nTELEGRAM_BASE_URL=https://t.me/s\n",
            "app/release-content.local.default.json": b'{"version":"fixture"}',
        }
        entries = []
        for name, content in files.items():
            path = runtime / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
            entries.append({"path": name, "type": "file", "size": len(content),
                            "sha256": hashlib.sha256(content).hexdigest()})
        inventory = {"source": {"image_id": "sha256:" + "a" * 64}, "files": entries,
                     "file_count": len(entries)}
        (runtime / "runtime-inventory.json").write_text(json.dumps(inventory), encoding="utf-8")
        return runtime

    def test_runtime_inventory_detects_program_changes(self):
        runtime = self.runtime_fixture()
        setup.verify_runtime(runtime, "sha256:" + "a" * 64)
        (runtime / "app/dist-final/app.js").write_bytes(b"altered")
        with self.assertRaises(setup.SetupError):
            setup.verify_runtime(runtime, "sha256:" + "a" * 64)

    def test_wrong_version_rejected(self):
        with self.assertRaises(setup.SetupError):
            setup.verify_runtime(self.runtime_fixture(), "sha256:" + "b" * 64)

    @unittest.skipUnless(hasattr(os, "symlink"), "Requires symlink support")
    def test_configuration_is_generated_once_then_preserved(self):
        runtime = self.runtime_fixture()
        var = self.root / "state"
        var.mkdir()
        with mock.patch.object(setup.os, "chown", create=True) as chown:
            setup.initialize_state(var, runtime)
            original = (var / "config/env").read_bytes()
            self.assertNotIn(b"example-only", original)
            self.assertEqual(original.count(b"JWT_SECRET="), 1)
            generated = next(line.split(b"=", 1)[1] for line in original.splitlines() if line.startswith(b"JWT_SECRET="))
            self.assertGreaterEqual(len(generated), 32)
            for pattern in (rb"[a-z]", rb"[A-Z]", rb"[0-9]", rb"[^A-Za-z0-9]"):
                self.assertIsNotNone(re.search(pattern, generated))
            personalized = b"JWT_SECRET=synthetic-kept\nOTHER_SETTING=fixture\n"
            (var / "config/env").write_bytes(personalized)
            (var / "config/release-content.local.json").write_bytes(b'{"version":"custom-fixture"}')
            setup.initialize_state(var, runtime)
            chown.assert_not_called()
            self.assertEqual((var / "config/env").read_bytes(), personalized)
            self.assertEqual((var / "config/release-content.local.json").read_bytes(), b'{"version":"custom-fixture"}')
            self.assertEqual((runtime / "app/data").resolve(), (var / "data").resolve())

    def test_existing_state_path_never_overwritten(self):
        link, target = self.root / "existing", self.root / "data"
        link.write_bytes(b"keep")
        target.mkdir()
        with self.assertRaises(setup.SetupError):
            setup.link_state(link, target)
        self.assertEqual(link.read_bytes(), b"keep")

    def test_pid_reuse_blocks_stop_signal(self):
        record = {"pid": 123, "start_ticks": "111"}
        with mock.patch.object(lifecycle, "read_record", return_value=record), \
             mock.patch.object(lifecycle, "identity", return_value={"start_ticks": "222"}), \
             mock.patch.object(lifecycle.os, "kill") as kill:
            with self.assertRaisesRegex(RuntimeError, "identity_changed"):
                lifecycle.stop(self.root, self.root, mock.Mock(pw_uid=10), self.root / "record")
            kill.assert_not_called()

    def test_dead_process_without_matching_receipt_blocks_stop(self):
        (self.root / "run").mkdir()
        receipt = self.root / "run/shutdown.json"
        receipt.write_text(json.dumps({"supervisor_pid": 124, "clean": True}), encoding="utf-8")
        with mock.patch.object(lifecycle, "read_record", return_value={"pid": 123}), \
             mock.patch.object(lifecycle, "identity", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "shutdown_not_confirmed"):
                lifecycle.stop(self.root, self.root, mock.Mock(pw_uid=10), self.root / "record")

    def test_pending_record_blocks_spawn_and_stop(self):
        record = self.root / "service.json"
        record.with_name(record.name + ".pending").write_bytes(b"interrupted fixture")
        with mock.patch.object(lifecycle, "read_record", return_value=None), \
             mock.patch.object(lifecycle.subprocess, "Popen") as spawn:
            with self.assertRaisesRegex(RuntimeError, "unfinished_lifecycle"):
                lifecycle.start(self.root, self.root, mock.Mock(pw_uid=10), record, 8008, 18009)
            with self.assertRaisesRegex(RuntimeError, "unfinished_lifecycle"):
                lifecycle.stop(self.root, self.root, mock.Mock(pw_uid=10), record)
            spawn.assert_not_called()

    def test_record_failure_never_releases_application_start_gate(self):
        (self.root / "private").mkdir()
        child = mock.Mock(pid=123)
        account = mock.Mock(pw_uid=10, pw_gid=10, pw_name="CloudSaver")
        with mock.patch.object(lifecycle, "read_record", return_value=None), \
             mock.patch.object(lifecycle, "reachable", return_value=False), \
             mock.patch.object(lifecycle, "identity", return_value={"start_ticks": "123"}), \
             mock.patch.object(lifecycle, "atomic_json", side_effect=OSError("synthetic disk error")), \
             mock.patch.object(setup, "setup"), \
             mock.patch.object(setup, "read_options", return_value={"node_env": "production"}), \
             mock.patch.object(lifecycle.subprocess, "Popen", return_value=child):
            with self.assertRaises(OSError):
                lifecycle.start(self.root, self.root, account, self.root / "private/service.json", 8008, 18009)
        child.stdin.write.assert_not_called()
        child.stdin.close.assert_called_once()
        child.wait.assert_called_once_with(timeout=10)

    def test_runtime_mode_is_explicit_and_validated_separately_from_personal_env(self):
        uid = os.getuid() if hasattr(os, "getuid") else 0
        path = self.root / "runtime-options.json"
        path.write_text('{"node_env":"development"}', encoding="utf-8")
        self.assertEqual(setup.read_options(self.root, expected_uid=uid), {"node_env": "development"})
        path.write_text('{"node_env":"untrusted-mode"}', encoding="utf-8")
        with self.assertRaises(setup.SetupError):
            setup.read_options(self.root, expected_uid=uid)

    def test_snapshot_holds_lifecycle_lock_for_whole_operation(self):
        import contextlib
        import snapshot_state
        held = {"value": False}
        @contextlib.contextmanager
        def lock(var):
            held["value"] = True
            try:
                yield var / "private/service.json"
            finally:
                held["value"] = False
        def copy(var):
            self.assertTrue(held["value"])
            return {"complete": True}
        sys.path.insert(0, str(ROOT / "runtime"))
        import lifecycle as native_module
        with mock.patch.object(native_module, "locked", side_effect=lock), \
             mock.patch.object(snapshot_state, "snapshot_locked", side_effect=copy):
            self.assertEqual(snapshot_state.snapshot(self.root), {"complete": True})
        self.assertFalse(held["value"])

    def test_fpk_allowlist_rejects_private_file(self):
        payload = {name: b"source fixture" for name in build.SOURCES}
        payload.update({"ui/config": b"{}", "ui/images/icon_64.png": b"png", "ui/images/icon_256.png": b"png"})
        tampered = dict(payload, **{"data/database.sqlite": b"must not publish",
                                    "config/privilege": b'{"defaults":{"run-as":"package"}}',
                                    "config/resource": b"{}"})
        app = build.tar_bytes(tampered, compressed=True)
        outer = {name: b"" for name in ("ICON.PNG", "ICON_256.PNG", "LICENSE", "wizard/install")}
        outer.update({"cmd/" + name: b"#!/bin/sh\n" for name in build.hooks()})
        outer.update({"config/privilege": b'{"defaults":{"run-as":"package"}}', "config/resource": b"{}",
                      "app.tgz": app, "manifest": ("checksum = " + hashlib.md5(app).hexdigest() + "\n").encode()})
        fpk = self.root / "bad.fpk"
        fpk.write_bytes(build.tar_bytes(outer, compressed=True))
        with mock.patch.object(build, "wheel_manifest", return_value=[]):
            with self.assertRaisesRegex(ValueError, "allowlist"):
                build.verify_fpk(fpk, payload, signed=False)

    def test_lifecycle_never_switches_user_and_uses_only_vendored_python(self):
        (self.root / "private").mkdir()
        child = mock.Mock(pid=123)
        account = mock.Mock(pw_uid=10, pw_gid=10, pw_name="CloudSaver")
        record = {"start_ticks": "123"}
        with mock.patch.object(lifecycle, "read_record", return_value=None),              mock.patch.object(lifecycle, "reachable", side_effect=[False, False, True]),              mock.patch.object(lifecycle, "identity", return_value=record),              mock.patch.object(lifecycle, "atomic_json"),              mock.patch.object(lifecycle, "matches", return_value=True),              mock.patch.object(lifecycle, "owns_port", return_value=True),              mock.patch.object(setup, "setup"),              mock.patch.object(setup, "read_options", return_value={"node_env": "production"}),              mock.patch.object(lifecycle.subprocess, "Popen", return_value=child) as spawn:
            child.poll.return_value = None
            lifecycle.start(self.root, self.root, account, self.root / "private/service.json", 8008, 18009)
        options = spawn.call_args.kwargs
        for forbidden in ("user", "group", "extra_groups"):
            self.assertNotIn(forbidden, options)
        environment = options["env"]
        self.assertEqual(environment["PYTHONPATH"], str(self.root / "vendor/python"))
        self.assertEqual(environment["PYTHONNOUSERSITE"], "1")
        for flag in lifecycle.VENDOR_FLAGS:
            self.assertEqual(environment[flag], "1")

    def test_failures_are_reported_to_app_center_without_paths(self):
        log = self.root / "app-center.log"
        with mock.patch.dict(os.environ, {"TRIM_TEMP_LOGFILE": str(log)}):
            for code, expected in (("application_port_in_use", "端口"), ("http_request_failed", "镜像"),
                                   ("all_registry_sources_failed", "Docker Hub"),
                                   ("download_digest_mismatch", "摘要校验"),
                                   ("clean_shutdown_not_confirmed", "上次停止"),
                                   ("legacy_root_layout", "迁移"), ("SomethingElse", "SomethingElse")):
                lifecycle.report_failure(code)
                text = log.read_text(encoding="utf-8")
                self.assertIn(expected, text)
                self.assertNotIn(str(self.root), text)
        with mock.patch.dict(os.environ, {}, clear=True):
            lifecycle.report_failure("application_port_in_use")  # no log target: silently ignored

    def test_invalid_service_port_is_reported_not_raised(self):
        log = self.root / "app-center.log"
        with mock.patch.dict(os.environ, {"TRIM_TEMP_LOGFILE": str(log), "TRIM_SERVICE_PORT": "80x"}):
            self.assertEqual(lifecycle.main(["start", "--base", str(self.root), "--var", str(self.root),
                                             "--user", "CloudSaver"]), 1)
        self.assertIn("端口", log.read_text(encoding="utf-8"))

    def test_migration_names_must_stay_inside_the_data_directory(self):
        import migrate_legacy_layout as migrate
        self.assertEqual(migrate.safe_relative("runtime/app/x"), ("runtime", "app", "x"))
        for name in ("/etc/shadow", "../x", "a/../../b", "a//b", "", "./a"):
            with self.assertRaises(ValueError):
                migrate.safe_relative(name)

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "geteuid"), "Requires POSIX fd-relative chown")
    def test_migration_walk_never_follows_links_and_changes_only_named_entries(self):
        import migrate_legacy_layout as migrate
        var, outside = self.root / "var", self.root / "outside"
        (var / "runtime/etc").mkdir(parents=True)
        outside.mkdir()
        (outside / "secret").write_text("x")
        (var / "runtime/etc/passwd").write_text("fixture")
        (var / "link").symlink_to(outside)
        names = [relative for relative, _, _, _ in migrate.walk(var)]
        self.assertIn("link", names)
        self.assertNotIn("link/secret", names)
        uid, gid = os.geteuid(), os.getegid()
        with mock.patch.object(migrate.os, "chown", wraps=os.chown) as chown:
            changed = migrate.chown_entries(var, {"runtime/etc/passwd", "link"}, uid, gid)
        self.assertEqual(sorted(changed), ["link", "runtime/etc/passwd"])
        for call in chown.call_args_list:
            self.assertFalse(call.kwargs["follow_symlinks"])
            self.assertIn("dir_fd", call.kwargs)

    def test_migration_waits_for_every_account_process(self):
        import migrate_legacy_layout as migrate
        proc = self.root / "proc"
        for pid in ("12", "34", "self"):
            (proc / pid).mkdir(parents=True)
        uid = (proc / "12").stat().st_uid
        self.assertEqual(sorted(migrate.account_processes(uid, proc)), [12, 34])
        self.assertEqual(migrate.account_processes(uid + 1, proc), [])

    @unittest.skipUnless(hasattr(os, "geteuid"), "Requires POSIX ownership")
    def test_legacy_root_owned_layout_is_detected(self):
        var = self.root / "var"
        (var / "private").mkdir(parents=True)
        lifecycle.check_layout(var)
        real = Path.lstat
        def lstat(path, *args, **kwargs):
            info = real(path, *args, **kwargs)
            if path.name == "private":
                return os.stat_result((info.st_mode, info.st_ino, info.st_dev, info.st_nlink, os.geteuid() + 1,
                                       info.st_gid, info.st_size, 0, 0, 0))
            return info
        with mock.patch.object(Path, "lstat", lstat):
            with self.assertRaisesRegex(RuntimeError, "legacy_root_layout"):
                lifecycle.check_layout(var)

    def test_setup_refuses_root(self):
        with mock.patch.object(setup.os, "geteuid", return_value=0, create=True),              mock.patch.dict(sys.modules, {"pwd": mock.Mock(getpwnam=lambda name: mock.Mock(pw_uid=0))}):
            with self.assertRaisesRegex(setup.SetupError, "application_user_required"):
                setup.setup(self.root, self.root, "CloudSaver")

    def test_archive_paths_and_linked_build_inputs_rejected(self):
        with self.assertRaises(ValueError):
            build.tar_bytes({"../escape": b"x"}, compressed=False)
        target = self.root / "target"
        target.write_bytes(b"fixture")
        link = self.root / "link"
        link.symlink_to(target)
        with self.assertRaises(ValueError):
            build.reject_links(link)


if __name__ == "__main__":
    unittest.main()
