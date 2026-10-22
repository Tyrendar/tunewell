"""Updating yt-dlp without a new app version (the Android app; see docs/ANDROID.md).

YouTube changes often, and an old yt-dlp then stops working. yt-dlp and its challenge
solver (yt-dlp-ejs) are pure Python, so the app can fetch a newer release from PyPI and
use it from the next start:

- check() looks up the latest yt-dlp on PyPI and, if newer, downloads it and the
  yt-dlp-ejs version it pins, verifies both against PyPI's SHA-256 digests, and unpacks
  them into  <updates dir>/<version>/ , recorded in  current.json  only once complete.
- The new version is used from the app's next start (activate(), before anything loads
  yt-dlp). Never while the app runs: other threads may be loading or using yt-dlp at any
  moment (the app imports it where it uses it), and swapping the loaded modules under them
  leaves a mix of both versions that fails until the app restarts. A version that doesn't
  import at startup is set aside and the built-in one is used.
- revert() goes back to the built-in copy, also from the next start.

Enabled by TUNEWELL_UPDATES_DIR (set by the Android app). Desktop installs update yt-dlp
with pip instead, so there these report "not supported".
"""

from __future__ import annotations

import hashlib
import importlib.metadata
import io
import json
import os
import re
import shutil
import sys
import threading
import time
import zipfile
from typing import Any

PACKAGES = ("yt-dlp", "yt-dlp-ejs")
PYPI = "https://pypi.org/pypi"
AUTO_CHECK_INTERVAL = 24 * 60 * 60
TIMEOUT = 30

_lock = threading.Lock()
_state: dict[str, Any] = {"checking": False, "lastResult": None}
_built_in: str | None = None
_active: str | None = None
# The downloaded folder in use (its files are loaded, so it stays until the next start).
_active_folder: str | None = None


def _dir() -> str | None:
    return os.environ.get("TUNEWELL_UPDATES_DIR") or None


def _manifest_path(base: str) -> str:
    return os.path.join(base, "current.json")


def _read_manifest(base: str) -> dict[str, Any] | None:
    try:
        with open(_manifest_path(base), encoding="utf-8") as f:
            manifest = json.load(f)
        return manifest if isinstance(manifest, dict) and isinstance(manifest.get("folder"), str) else None
    except (OSError, ValueError):
        return None


def _installed_version() -> str | None:
    try:
        return importlib.metadata.version("yt-dlp")
    except importlib.metadata.PackageNotFoundError:
        return None


def activate() -> None:
    """Uses the downloaded yt-dlp, if any. Called at startup, before yt-dlp is first used."""
    global _built_in
    _built_in = _installed_version()
    base = _dir()
    manifest = _read_manifest(base) if base else None
    if base and manifest:
        _use(base, manifest["folder"])
    if base and os.path.isdir(base):
        _remove_downloads(base, keep={_active_folder})


def _forget_loaded_ytdlp() -> None:
    """The next import loads yt-dlp afresh (from the first folder on sys.path). Only safe
    while nothing else is using yt-dlp: at startup, or when a version fails to load."""
    for name in [m for m in sys.modules if m in ("yt_dlp", "yt_dlp_ejs") or m.startswith(("yt_dlp.", "yt_dlp_ejs."))]:
        del sys.modules[name]


def _use(base: str, folder_name: str) -> bool:
    """Switches to a downloaded yt-dlp; on any problem stays with the current one. Startup
    only (activate): see the module's notes."""
    global _active, _active_folder
    folder = os.path.join(base, folder_name)
    if not os.path.isdir(folder):
        return False
    previous = os.path.join(base, _active_folder) if _active_folder else None
    if previous in sys.path:
        sys.path.remove(previous)
    sys.path.insert(0, folder)
    _forget_loaded_ytdlp()
    try:
        import yt_dlp.version

        _active, _active_folder = yt_dlp.version.__version__, folder_name
        print(f"updates: using yt-dlp {_active} (built in: {_built_in})", file=sys.stderr)
        return True
    except Exception as e:  # a broken download must never break playback
        print(f"updates: downloaded yt-dlp doesn't load ({e!r}); keeping the current one", file=sys.stderr)
        sys.path.remove(folder)
        if previous:
            sys.path.insert(0, previous)
        _forget_loaded_ytdlp()
        manifest = _manifest_path(base)
        if os.path.exists(manifest):
            os.replace(manifest, manifest + ".broken")
        return False


def status() -> dict[str, Any]:
    base = _dir()
    manifest = _read_manifest(base) if base else None
    active = _active or _built_in or _installed_version()
    # What the next start will use, if that's not what runs now.
    next_start = manifest["version"] if manifest else (_built_in or _installed_version())
    return {
        "supported": base is not None,
        "builtIn": _built_in or _installed_version(),
        "active": active,
        "updated": _active is not None and _active != (_built_in or _installed_version()),
        "pending": next_start if next_start and _version_key(next_start) != _version_key(active or "") else None,
        "checking": _state["checking"],
        "lastResult": _state["lastResult"],
    }


def check(force: bool = True) -> dict[str, Any]:
    """Starts a check (and download) in the background; status() reports the outcome.
    force=False checks only if the last check was more than a day ago."""
    base = _dir()
    if not base:
        return status()
    with _lock:
        if _state["checking"]:
            return status()
        if not force and time.time() - _last_check(base) < AUTO_CHECK_INTERVAL:
            return status()
        _state["checking"] = True
    threading.Thread(target=_run_check, args=(base,), name="yt-dlp-update", daemon=True).start()
    return status()


def revert() -> dict[str, Any]:
    """Back to the built-in yt-dlp, from the next start (the running one is left alone)."""
    base = _dir()
    if base:
        for name in os.listdir(base) if os.path.isdir(base) else []:
            if name.startswith("current.json"):
                os.remove(os.path.join(base, name))
        # The folder in use goes at the next start.
        _remove_downloads(base, keep={_active_folder})
        _state["lastResult"] = {"outcome": "reverted"}
    return status()


def _remove_downloads(base: str, keep: set[str | None]) -> None:
    for name in os.listdir(base):
        if name.startswith("yt-dlp-") and name not in keep:
            shutil.rmtree(os.path.join(base, name), ignore_errors=True)


def handle(action: str) -> dict[str, Any]:
    """The service's "updates" method: status | check | auto | revert."""
    if action == "status":
        return status()
    if action in ("check", "auto"):
        return check(force=action == "check")
    if action == "revert":
        return revert()
    from .errors import InvalidRequest

    raise InvalidRequest(f"unknown updates action: {action!r}")


# --- the check itself ---------------------------------------------------------------------


def _last_check(base: str) -> float:
    try:
        return os.path.getmtime(os.path.join(base, "last-check"))
    except OSError:
        return 0.0


def _run_check(base: str) -> None:
    try:
        os.makedirs(base, exist_ok=True)
        _state["lastResult"] = _check_and_download(base)
        with open(os.path.join(base, "last-check"), "w", encoding="utf-8") as f:
            f.write(str(int(time.time())))
    except Exception as e:
        print(f"updates: check failed: {e!r}", file=sys.stderr)
        _state["lastResult"] = {"outcome": "failed", "message": str(e) or type(e).__name__}
    finally:
        _state["checking"] = False


def _version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version))


def _check_and_download(base: str) -> dict[str, Any]:
    import requests

    latest = requests.get(f"{PYPI}/yt-dlp/json", timeout=TIMEOUT).json()
    version = latest["info"]["version"]
    manifest = _read_manifest(base)
    # The newest there is: in use, or already downloaded for the next start.
    current = max(
        (v for v in (_active, _built_in, _installed_version(), manifest and manifest.get("version")) if v),
        key=_version_key,
        default="0",
    )
    if _version_key(version) <= _version_key(current):
        return {"outcome": "current", "version": current}

    ejs_pin = next(
        (m.group(1) for req in latest["info"].get("requires_dist") or [] if (m := re.match(r"yt-dlp-ejs\s*==\s*([\w.]+)", req))),
        None,
    )
    folder = f"yt-dlp-{version}"
    staging = os.path.join(base, folder + ".partial")
    shutil.rmtree(staging, ignore_errors=True)
    os.makedirs(staging)
    _install_wheel(requests, "yt-dlp", version, staging)
    if ejs_pin:
        _install_wheel(requests, "yt-dlp-ejs", ejs_pin, staging)

    # Checked without loading it (this process keeps its yt-dlp): it must be the release asked for.
    downloaded = _downloaded_version(staging)
    if downloaded is None or _version_key(downloaded) != _version_key(version):
        shutil.rmtree(staging, ignore_errors=True)
        return {"outcome": "failed", "message": f"the download isn't yt-dlp {version}; keeping {current}"}

    final = os.path.join(base, folder)
    shutil.rmtree(final, ignore_errors=True)
    os.replace(staging, final)
    tmp = _manifest_path(base) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": version, "folder": folder, "ejs": ejs_pin, "downloadedAt": int(time.time())}, f)
    os.replace(tmp, _manifest_path(base))
    # Older downloads go; the one in use stays until the next start.
    _remove_downloads(base, keep={folder, _active_folder})
    return {"outcome": "updated", "version": version, "fromNextStart": True}


def _downloaded_version(folder: str) -> str | None:
    """The version a downloaded yt-dlp says it is (read from its file, not imported)."""
    try:
        with open(os.path.join(folder, "yt_dlp", "version.py"), encoding="utf-8") as f:
            match = re.search(r"""^__version__\s*=\s*['"]([^'"]+)['"]""", f.read(), re.MULTILINE)
    except OSError:
        return None
    return match.group(1) if match and os.path.isfile(os.path.join(folder, "yt_dlp", "__init__.py")) else None


def _install_wheel(requests: Any, package: str, version: str, dest: str) -> None:
    """Downloads the package's pure-Python wheel, checks its SHA-256 and unpacks it."""
    release = requests.get(f"{PYPI}/{package}/{version}/json", timeout=TIMEOUT).json()
    wheel = next(
        (u for u in release["urls"] if u.get("packagetype") == "bdist_wheel" and u["filename"].endswith("-py3-none-any.whl")),
        None,
    )
    if wheel is None:
        raise RuntimeError(f"no pure-Python wheel for {package} {version}")
    data = requests.get(wheel["url"], timeout=TIMEOUT).content
    if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
        raise RuntimeError(f"{wheel['filename']} doesn't match PyPI's checksum")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for member in archive.namelist():
            # Stay inside dest whatever the archive says.
            target = os.path.realpath(os.path.join(dest, member))
            if not target.startswith(os.path.realpath(dest) + os.sep):
                raise RuntimeError(f"unsafe path in {wheel['filename']}: {member}")
        archive.extractall(dest)
