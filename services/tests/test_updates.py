"""The Android app's yt-dlp updater, against a fake PyPI (no network)."""

import hashlib
import io
import os
import shutil
import sys
import tempfile
import unittest
import zipfile
from unittest import mock

from tunewell_source import updates


def wheel(files: dict[str, str]) -> bytes:
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, text in files.items():
            archive.writestr(name, text)
    return data.getvalue()


class FakePyPI:
    """Answers the three kinds of request the updater makes."""

    def __init__(self, version: str, ytdlp_wheel: bytes, ejs_wheel: bytes, bad_digest: bool = False):
        self.version = version
        self.files = {"yt-dlp": ytdlp_wheel, "yt-dlp-ejs": ejs_wheel}
        self.bad_digest = bad_digest

    def get(self, url, timeout):
        response = mock.Mock()
        if url == f"{updates.PYPI}/yt-dlp/json":
            response.json.return_value = {
                "info": {"version": self.version, "requires_dist": ["yt-dlp-ejs==9.9.9; extra == 'default'"]}
            }
        elif url.startswith(updates.PYPI):
            package = url.split("/")[-3]
            data = self.files[package]
            digest = "0" * 64 if self.bad_digest else hashlib.sha256(data).hexdigest()
            name = package.replace("-", "_")
            response.json.return_value = {
                "urls": [
                    {"packagetype": "sdist", "filename": f"{name}.tar.gz", "url": "x", "digests": {"sha256": ""}},
                    {
                        "packagetype": "bdist_wheel",
                        "filename": f"{name}-1-py3-none-any.whl",
                        "url": f"https://files/{package}.whl",
                        "digests": {"sha256": digest},
                    },
                ]
            }
        else:
            response.content = self.files[url.rsplit("/", 1)[1].removesuffix(".whl")]
        return response


GOOD_YTDLP = wheel({"yt_dlp/__init__.py": "", "yt_dlp/version.py": "__version__ = '2099.1.1'\n"})
BROKEN_YTDLP_WITH_VERSION = wheel({"yt_dlp/__init__.py": "raise ImportError('broken release')\n", "yt_dlp/version.py": "__version__ = '2099.1.1'\n"})
EJS = wheel({"yt_dlp_ejs/__init__.py": ""})


def loaded_version() -> str:
    import yt_dlp.version

    return yt_dlp.version.__version__


class UpdaterTests(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp(prefix="tunewell-updates-")
        self.saved_path = list(sys.path)
        self.addCleanup(self.restore)
        self.built_in = loaded_version()
        env = mock.patch.dict(os.environ, {"TUNEWELL_UPDATES_DIR": self.base})
        env.start()
        self.addCleanup(env.stop)
        updates._active = updates._active_folder = None
        updates._state.update(checking=False, lastResult=None)
        updates.activate()

    def restore(self):
        sys.path[:] = self.saved_path
        updates._forget_loaded_ytdlp()
        updates._active = updates._active_folder = None
        shutil.rmtree(self.base, ignore_errors=True)

    def check(self, pypi: FakePyPI):
        with mock.patch("requests.get", pypi.get):
            updates._run_check(self.base)
        return updates.status()

    def test_not_supported_without_an_updates_folder(self):
        with mock.patch.dict(os.environ, {"TUNEWELL_UPDATES_DIR": ""}):
            self.assertFalse(updates.handle("status")["supported"])

    def next_start(self):
        """What happens when the app starts again: a fresh Python, then activate()."""
        updates._active = updates._active_folder = None
        sys.path[:] = self.saved_path
        updates._forget_loaded_ytdlp()
        updates.activate()

    def test_a_newer_release_is_used_from_the_next_start_and_revert_goes_back(self):
        status = self.check(FakePyPI("2099.1.1", GOOD_YTDLP, EJS))
        self.assertEqual(status["lastResult"], {"outcome": "updated", "version": "2099.1.1", "fromNextStart": True})
        self.assertEqual((updates._version_key(status["active"]), status["pending"], status["updated"]), (updates._version_key(self.built_in), "2099.1.1", False))
        self.assertEqual(loaded_version(), self.built_in, "the running app keeps its yt-dlp")
        self.assertTrue(os.path.isdir(os.path.join(self.base, "yt-dlp-2099.1.1", "yt_dlp_ejs")))
        self.assertEqual(self.check(FakePyPI("2099.1.1", GOOD_YTDLP, EJS))["lastResult"]["outcome"], "current", "not downloaded twice")

        self.next_start()
        self.assertEqual(loaded_version(), "2099.1.1")
        status = updates.status()
        self.assertEqual((status["active"], status["pending"], status["updated"]), ("2099.1.1", None, True))

        status = updates.handle("revert")
        self.assertEqual((status["active"], updates._version_key(status["pending"])), ("2099.1.1", updates._version_key(self.built_in)))
        self.assertEqual(loaded_version(), "2099.1.1", "the running app keeps its yt-dlp")
        self.assertFalse(os.path.exists(os.path.join(self.base, "current.json")))
        self.next_start()
        self.assertEqual(loaded_version(), self.built_in)

    def test_a_check_never_swaps_the_yt_dlp_other_threads_are_using(self):
        import yt_dlp

        in_use = sys.modules["yt_dlp"]
        self.check(FakePyPI("2099.1.1", GOOD_YTDLP, EJS))
        self.assertIs(sys.modules["yt_dlp"], in_use)
        self.assertIs(yt_dlp, in_use)

    def test_nothing_happens_when_already_current(self):
        status = self.check(FakePyPI(self.built_in, GOOD_YTDLP, EJS))
        self.assertEqual(status["lastResult"]["outcome"], "current")
        self.assertFalse(status["updated"])
        self.assertIsNone(status["pending"])

    def test_a_download_that_doesnt_match_pypi_is_refused(self):
        status = self.check(FakePyPI("2099.1.1", GOOD_YTDLP, EJS, bad_digest=True))
        self.assertEqual(status["lastResult"]["outcome"], "failed")
        self.assertIn("checksum", status["lastResult"]["message"])
        self.assertEqual(loaded_version(), self.built_in)

    def test_a_download_of_another_version_is_refused(self):
        status = self.check(FakePyPI("2099.2.2", GOOD_YTDLP, EJS))  # says 2099.1.1 inside
        self.assertEqual(status["lastResult"]["outcome"], "failed")
        self.assertIsNone(status["pending"])
        self.assertFalse(os.path.exists(os.path.join(self.base, "current.json")))

    def test_a_release_that_doesnt_load_is_set_aside_at_the_next_start(self):
        status = self.check(FakePyPI("2099.1.1", BROKEN_YTDLP_WITH_VERSION, EJS))
        self.assertEqual(status["lastResult"]["outcome"], "updated")
        self.next_start()
        self.assertEqual(loaded_version(), self.built_in)
        self.assertFalse(updates.status()["updated"])
        self.assertFalse(os.path.exists(os.path.join(self.base, "current.json")))

    def test_automatic_checks_run_at_most_daily(self):
        with open(os.path.join(self.base, "last-check"), "w") as f:
            f.write("now")
        with mock.patch.object(updates.threading, "Thread") as thread:
            updates.handle("auto")
            thread.assert_not_called()
            updates.handle("check")
            thread.assert_called_once()


if __name__ == "__main__":
    unittest.main()
