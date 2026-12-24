"""Offline contract tests, with no Telegram account or vendor image required."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from runtime import channel_assets


ROOT = Path(__file__).resolve().parents[1]


class ChannelSearchTests(unittest.TestCase):
    def test_native_search_and_web_adapters(self):
        # The packaged Node runs via the musl loader. Its process.execPath is
        # that loader, so --test cannot spawn child scripts through execPath.
        for script in ("tests/channel_search.test.cjs", "tests/web_companion.test.cjs"):
            with self.subTest(script=script):
                result = subprocess.run(
                    [shutil.which("node") or "node", "--test-reporter=tap", script],
                    cwd=ROOT, capture_output=True, encoding="utf-8", errors="replace", timeout=30,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertRegex(result.stdout, r"(?m)^# pass [1-9][0-9]*\s*$")
                self.assertRegex(result.stdout, r"(?m)^# fail 0\s*$")
                self.assertRegex(result.stdout, r"(?m)^# skipped 0\s*$")

    def test_rewrites_require_an_exact_build_and_do_not_touch_files(self):
        a = channel_assets
        with tempfile.TemporaryDirectory() as work:
            root = Path(work).resolve()
            self.assertEqual(a.prepare(root), {})
            (root / "assets").mkdir()
            # Minimal synthetic input has the same integration points without
            # including any upstream bundle in the repository.
            files = {}
            for name, replacements in a.EDITS.items():
                files[root / "assets" / name] = "\n".join(old for old, _ in replacements).encode()
            entries = ['{url:"assets/' + name + '",revision:null}' for name in a.EDITS]
            files[root / "sw.js"] = ('worker.precacheAndRoute([' + ','.join(entries) + '])').encode()
            for path, data in files.items():
                path.write_bytes(data)
            with self.assertRaisesRegex(ValueError, "digest"):
                a.prepare(root)
            digests = {path.name: hashlib.sha256(data).hexdigest() for path, data in files.items()}
            with patch.dict(a.DIGESTS, digests):
                result = a.prepare(root)
                self.assertIn(a.HELPER_URL, result)
                self.assertIn(a.STYLE_URL, result)
                self.assertIn(a.TELEGRAM_STYLE, result)
                self.assertIn(a.TELEGRAM_URL, result)
                for source in (a.DESKTOP, a.MOBILE):
                    self.assertIn(b'fn-telegram-binding', result["/assets/" + source])
                for source in (a.HOME, a.MOBILE_HOME):
                    self.assertIn(b'location.replace("/login")', result["/assets/" + source])
                self.assertIn(b"fnCS.privateLinkCache", result["/assets/" + a.STORE])
                self.assertEqual(result["/assets/" + a.STORE].count(b'69000'), 2)
                self.assertIn(b"Math.max(fe,75000)", result["/assets/" + a.STORE])
                self.assertIn(b".fn-external-post", result[a.STYLE_URL])
                self.assertIn(a.STYLE_URL.encode(), result[a.HELPER_URL])
                for url, script in result.items():
                    if url != '/sw.js':
                        self.assertIn(hashlib.sha256(script).hexdigest().encode(), result['/sw.js'])
                self.assertIn(b"fnCS.complete", result["/assets/" + a.STORE])
                self.assertIn(b"fnCS.remember", result["/assets/" + a.STORE])
                self.assertIn(b"fnPriorCache:e.fnView!==4||!!r.fnPriorCache", result["/assets/" + a.STORE])
                self.assertEqual(result["/assets/" + a.CARDS].count(b"fnCS.CardLinks"), 3)
                self.assertEqual(result["/assets/" + a.TABS].count(b"fnCS.CardLinks"), 1)
                self.assertIn(b"title:W.channelInfo.name+fnCS.count(W)", result["/assets/" + a.TABS])
                self.assertIn(("飞牛 " + a.VERSION).encode(), result["/assets/" + a.HOME])
                # Both desktop styles and the mobile tab need a component
                # render boundary so pagination updates the visible children.
                self.assertEqual(result["/assets/" + a.CARDS].count(b"fnCS.ChannelNotice"), 2)
                self.assertEqual(result["/assets/" + a.TABS].count(b"fnCS.ChannelNotice"), 1)
                self.assertEqual(result["/assets/" + a.CARDS].count(b"imageSrc:ze"), 2)
                self.assertEqual(result["/assets/" + a.TABS].count(b"imageSrc:Xn"), 1)
                self.assertIn(b'previewAvailable', result["/assets/" + a.DESKTOP])
                self.assertIn(b'previewAvailable', result["/assets/" + a.MOBILE])
                for path, data in files.items():
                    self.assertEqual(path.read_bytes(), data)
                (root / "assets" / a.MOBILE).write_bytes(b"unexpected")
                with self.assertRaisesRegex(ValueError, "digest"):
                    a.prepare(root)

    def test_ambiguous_or_missing_view_anchor_is_rejected(self):
        for data in ("", "test test"):
            with self.assertRaises(ValueError):
                channel_assets.replace_once(data, "test", "replacement")


if __name__ == "__main__":
    unittest.main()
