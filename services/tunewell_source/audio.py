"""Audio download with yt-dlp.

Two phases, so playback can start before the download finishes:
  resolve()  - ask YouTube for the stream and pick a reachable server (seconds)
  download() - write the file, switching servers if one stalls (background)
No conversion (no FFmpeg): the app plays the file as-is.
"""

from __future__ import annotations

import contextlib
import copy
import os
import re
import shutil
import socket
import ssl
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable, Iterator
from urllib.parse import parse_qs, urlparse

from .errors import Blocked, InvalidRequest, NetworkError, NotFound, SourceError

_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
# File names are chosen by the app ("Karma Police - Radiohead [youtube-<id>]"): any script,
# but never a path, control characters, or characters Windows forbids.
_FORBIDDEN_IN_NAME = re.compile(r'[\x00-\x1f<>:"/\\|?*]')
# The bracketed identity at the end of a name, and the old-style name that was only the identity.
_KEY_SUFFIX = re.compile(r" \[([a-z]+-[A-Za-z0-9_-]{1,64})\]$")
_LEGACY_STEM = re.compile(r"^[a-z]+-[A-Za-z0-9_-]{1,64}$")

# Opus (best quality per byte), then AAC; both play in the app's web view.
FORMAT = "bestaudio[acodec^=opus]/bestaudio[ext=m4a]/bestaudio"

# Audio quality for playing (Android: chosen per network, Settings > Playback): high is the
# best (Opus, about 130-160 kbps), normal about 70 kbps, low about 50 kbps (half the data).
QUALITY_FORMATS = {
    "high": FORMAT,
    "normal": "bestaudio[acodec^=opus][abr<=?100]/bestaudio[ext=m4a][abr<=?100]/worstaudio",
    "low": "worstaudio[acodec^=opus]/worstaudio[ext=m4a]/worstaudio",
}

# The YouTube client asked first: visionos gives direct streams without a JavaScript
# challenge. yt-dlp's own defaults (since 2026.10) start with a TV client whose challenge
# takes a phone's QuickJS 15 seconds or more per song; they are the fallback.
FAST_CLIENTS = ["visionos"]
# Its extractor settings. The HLS playlist isn't used (only direct streams can play while
# downloading), and fetching it costs 2-3 seconds per song.
FAST_ARGS = {"player_client": FAST_CLIENTS, "skip": ["hls"]}

# Substrings of YouTube's own refusal messages (yt-dlp passes them through).
# Checked in priority order, because messages overlap: a captcha refusal starts
# with "Video unavailable", and a private video's message mentions "sign in".
_BLOCKED_HINTS = ("not a bot", "captcha", "rate-limited", "try again later", "confirm your age")
_NOT_FOUND_HINTS = (
    "private video",
    "video unavailable",
    "video is unavailable",
    "video is not available",
    "has been removed",
    "no longer available",
    "has been terminated",
    "not available in your country",
    "not available from your location",
    "drm protected",
)
# After its retries run out, yt-dlp reports download failures as text only
# ("[download] Got error: ... Read timed out ... Giving up after 2 retries"),
# so network failures must also be recognised by message.
_NETWORK_HINTS = (
    "timed out",
    "connection reset",
    "connection aborted",
    "connection refused",
    "remote end closed",
    "network is unreachable",
    "name resolution",
    "getaddrinfo failed",
    "incomplete read",
    "incompleteread",
)


def node_runtime() -> dict[str, dict]:
    """yt-dlp needs a JavaScript runtime for YouTube's challenges; it defaults to
    Deno, but Node is far more commonly installed. Use Node if present.
    The Android app has no Node: it ships QuickJS and names it in TUNEWELL_QJS."""
    qjs = os.environ.get("TUNEWELL_QJS")
    if qjs:
        return {"quickjs": {"path": qjs}}
    path = shutil.which("node")
    return {"node": {"path": path}} if path else {}


PARTIAL_EXTENSIONS = ("part", "ytdl", "tmp", "temp")


def validate(source_id: Any, dest_dir: Any, basename: Any) -> None:
    if not isinstance(source_id, str) or not _VIDEO_ID.match(source_id):
        raise InvalidRequest("not a valid YouTube video id")
    if (
        not isinstance(basename, str)
        or not 1 <= len(basename) <= 200
        or basename.startswith(".")
        or basename != basename.strip()
        or _FORBIDDEN_IN_NAME.search(basename)
        or file_key(basename) is None
    ):
        raise InvalidRequest("invalid file name")
    if not isinstance(dest_dir, str) or not os.path.isabs(dest_dir):
        raise InvalidRequest("destination must be an absolute path")


def file_key(stem: str) -> str | None:
    """The song identity in a file name: "Title [youtube-abc]" or the old "youtube-abc"."""
    match = _KEY_SUFFIX.search(stem)
    if match:
        return match.group(1)
    return stem if _LEGACY_STEM.match(stem) else None


def find_complete(dest_dir: str, basename: str) -> str | None:
    """An already fully downloaded copy of the song named by `basename`, if any.

    Matched by the song's identity, not the whole name: a file named after an
    older title, or the old `youtube-<id>` style, is still the same song.
    """
    key = file_key(basename)
    try:
        names = os.listdir(dest_dir)
    except OSError:
        return None
    for name in sorted(names):
        stem, dot, ext = name.rpartition(".")
        path = os.path.join(dest_dir, name)
        if dot and key and file_key(stem) == key and ext.lower() not in PARTIAL_EXTENSIONS and os.path.isfile(path):
            if os.path.getsize(path) > 0:
                return path
    return None


def mime_type(path: str) -> str:
    ext = os.path.splitext(path)[1].lower()
    return {".webm": "audio/webm", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".opus": "audio/ogg"}.get(
        ext, "application/octet-stream"
    )


def build_options(
    dest_dir: str, basename: str, progress_hook: Callable[[dict], None] | None = None, fmt: str = FORMAT
) -> dict[str, Any]:
    from .ytdlp_log import YtDlpLogger

    return {
        "format": fmt,
        # "%" starts a yt-dlp template field, so a literal one (e.g. "100% Pure Love") is doubled.
        "outtmpl": {"default": os.path.join(dest_dir, basename.replace("%", "%%") + ".%(ext)s")},
        "noplaylist": True,
        "quiet": True,
        "noprogress": True,
        "logger": YtDlpLogger(),
        # A healthy stream never goes 10s without data; fail within ~30s, not minutes.
        "socket_timeout": 10,
        "retries": 2,
        "fragment_retries": 2,
        "overwrites": False,
        # The stream server reads the .part file while it grows; Windows can't rename
        # a file that is open, so give yt-dlp's final rename plenty of retries.
        "file_access_retries": 10,
        "progress_hooks": [progress_hook] if progress_hook else [],
        # yt-dlp caches YouTube's player scripts; keep that cache next to the audio.
        "cachedir": os.path.join(dest_dir, ".yt-dlp-cache"),
        "js_runtimes": node_runtime(),
        "extractor_args": {"youtube": FAST_ARGS},
    }


PROBE_TIMEOUT_SECONDS = 3
MAX_SERVERS = 3


def candidate_urls(url: str) -> list[str]:
    """The stream URL plus the same stream on YouTube's fallback servers.

    Stream URLs name a primary server and alternates (mn=primary,alt;
    fvip/mvi give the rrN prefix). YouTube's own player switches to an
    alternate when the primary can't be reached; yt-dlp doesn't, so we do.
    """
    parsed = urlparse(url)
    host = parsed.hostname or ""
    if not host.endswith(".googlevideo.com"):
        return [url]
    query = parse_qs(parsed.query)
    nodes = (query.get("mn", [""])[0]).split(",")[1:]
    numbers = sorted({query.get("fvip", [""])[0], query.get("mvi", [""])[0]} - {""})
    urls = [url]
    for node in nodes:
        for n in numbers:
            alt = f"rr{n}---{node}.googlevideo.com"
            if alt != host:
                candidate = url.replace(f"//{host}/", f"//{alt}/", 1)
                if candidate not in urls:
                    urls.append(candidate)
    return urls[:MAX_SERVERS]


def tls_reachable(host: str, timeout: float = PROBE_TIMEOUT_SECONDS) -> bool:
    """True if a TLS handshake with host completes quickly. Some servers accept
    the connection but never finish the handshake (seen behind a VPN)."""
    try:
        with socket.create_connection((host, 443), timeout=timeout) as sock:
            sock.settimeout(timeout)
            with ssl.create_default_context().wrap_socket(sock, server_hostname=host):
                return True
    except (OSError, ssl.SSLError):
        return False


def order_by_reachability(urls: list[str], probe: Callable[[str], bool]) -> list[str]:
    """Reachable servers first (keeping their order), then the rest. Probes run in parallel;
    a reachable primary server is used at once, without waiting for the others' probes."""
    if len(urls) < 2:
        return urls
    hosts = [urlparse(u).hostname or "" for u in urls]
    pool = ThreadPoolExecutor(max_workers=len(urls))
    try:
        probes = [pool.submit(probe, h) for h in hosts]
        if probes[0].result():
            return urls
        ok = [False] + [p.result() for p in probes[1:]]
    finally:
        pool.shutdown(wait=False)
    if any(ok):
        print(f"audio: {hosts[0]} unreachable, using fallback server", file=sys.stderr)
    return [u for u, good in zip(urls, ok) if good] + [u for u, good in zip(urls, ok) if not good]


def repoint(info: dict, old_url: str, new_url: str) -> dict:
    """Copy of an extracted info dict with every format on old_url's server moved to new_url's."""
    if new_url == old_url:
        return copy.deepcopy(info)
    # netloc, not hostname: "host:port" must be matched as a whole.
    old_origin = "//" + urlparse(old_url).netloc + "/"
    new_origin = "//" + urlparse(new_url).netloc + "/"
    result = copy.deepcopy(info)
    for entry in [result, *(result.get("formats") or []), *(result.get("requested_formats") or [])]:
        if isinstance(entry, dict) and isinstance(entry.get("url"), str):
            entry["url"] = entry["url"].replace(old_origin, new_origin, 1)
    return result


@dataclass
class Resolved:
    """A stream ready to download: what yt-dlp found and where the file will go."""

    info: dict
    url: str | None
    candidates: list[str]
    final_path: str
    size_bytes: int | None
    duration_ms: int | None


class AudioFetcher:
    def __init__(
        self,
        ydl_factory: Callable[[dict], Any] | None = None,
        probe: Callable[[str], bool] = tls_reachable,
    ) -> None:
        # Injectable so tests can run without yt-dlp touching the network.
        self._ydl_factory = ydl_factory
        self._probe = probe

    @contextlib.contextmanager
    def session(self, dest_dir: str, basename: str, progress_hook=None, fmt: str = FORMAT) -> Iterator[Any]:
        """A configured yt-dlp instance; any failure inside comes out classified."""
        factory = self._ydl_factory or _real_ydl
        try:
            with factory(build_options(dest_dir, basename, progress_hook, fmt)) as ydl:
                yield ydl
        except SourceError:
            raise
        except Exception as e:  # yt-dlp raises many types; classify them all
            raise classify(e) from e

    def resolve(self, ydl: Any, source_id: str, site: str = "https://music.youtube.com") -> Resolved:
        """Asks YouTube for the stream (audio, or what the session's format asks for) and orders servers by reachability."""
        url = f"{site}/watch?v={source_id}"
        try:
            info = _extract(ydl, url)
            if not _direct(info):
                raise SourceError("no direct stream")
        except SourceError as e:
            # The fast client failed or only offered a segmented stream: ask yt-dlp's
            # usual clients (slower, but they play what the fast one can't).
            if not _fast_clients(ydl):
                raise
            print(f"audio: {source_id}: {e}; asking YouTube's other clients", file=sys.stderr)
            ydl.params["extractor_args"] = {k: v for k, v in ydl.params["extractor_args"].items() if k != "youtube"}
            info = _extract(ydl, url)
        stream_url = _selected_url(info)
        candidates = candidate_urls(stream_url) if stream_url else []
        # With a proxy configured, raw probes would bypass it; just try servers in order.
        if candidates and not getattr(ydl, "proxies", None):
            candidates = order_by_reachability(candidates, self._probe)
        duration = info.get("duration")
        return Resolved(
            info=info,
            url=stream_url,
            candidates=candidates,
            final_path=os.path.abspath(ydl.prepare_filename(info)),
            size_bytes=_size(info, stream_url),
            duration_ms=int(duration * 1000) if isinstance(duration, (int, float)) and duration > 0 else None,
        )

    def download(self, ydl: Any, resolved: Resolved) -> str:
        """Writes the file, moving to the next server if one fails. Returns its path."""
        if not resolved.url:
            return _downloaded_path(ydl.process_ie_result(copy.deepcopy(resolved.info), download=True)) or ""
        last_error: SourceError | None = None
        for candidate in resolved.candidates:
            try:
                info = ydl.process_ie_result(repoint(resolved.info, resolved.url, candidate), download=True)
                return _downloaded_path(info) or resolved.final_path
            except Exception as e:
                last_error = e if isinstance(e, SourceError) else classify(e)
                if last_error.code != "network":
                    raise last_error from e
                print(f"audio: download from {urlparse(candidate).hostname} failed, trying next server", file=sys.stderr)
        assert last_error is not None
        raise last_error

    def fetch_audio(self, source_id: str, dest_dir: str, basename: str) -> dict[str, Any]:
        """Resolve and download in one go (blocking)."""
        validate(source_id, dest_dir, basename)
        os.makedirs(dest_dir, exist_ok=True)
        with self.session(dest_dir, basename) as ydl:
            resolved = self.resolve(ydl, source_id)
            path = self.download(ydl, resolved)

        if not path or not os.path.isfile(path) or os.path.getsize(path) == 0:
            raise SourceError("download finished but no audio file was written")
        if os.path.dirname(os.path.abspath(path)) != os.path.abspath(dest_dir):
            raise SourceError("audio was written outside the destination folder")
        return {
            "path": os.path.abspath(path),
            "format": os.path.splitext(path)[1][1:],
            "codec": resolved.info.get("acodec"),
            "sizeBytes": os.path.getsize(path),
            "durationMs": resolved.duration_ms,
        }


def _extract(ydl: Any, url: str) -> dict:
    try:
        info = ydl.extract_info(url, download=False)
    except Exception as e:
        raise classify(e) from e
    if not isinstance(info, dict):
        raise SourceError("YouTube returned no stream information")
    return info


def _direct(info: dict) -> bool:
    """True if every selected stream is a plain download (not HLS/DASH segments): only those
    have a known size, so playback can start while they download."""
    formats = info.get("requested_formats") or [info]
    return all(not isinstance(f, dict) or f.get("protocol", "https") in ("https", "http") for f in formats)


def _fast_clients(ydl: Any) -> bool:
    params = getattr(ydl, "params", None)
    return isinstance(params, dict) and (params.get("extractor_args") or {}).get("youtube") == FAST_ARGS


def _size(info: dict, url: str | None) -> int | None:
    """Exact size of the selected stream: yt-dlp's filesize, or YouTube's clen URL parameter."""
    size = info.get("filesize")
    if isinstance(size, int) and size > 0:
        return size
    if url:
        clen = parse_qs(urlparse(url).query).get("clen", [""])[0]
        if clen.isdigit() and int(clen) > 0:
            return int(clen)
    return None


def _selected_url(info: Any) -> str | None:
    if not isinstance(info, dict):
        return None
    for fmt in info.get("requested_formats") or [info]:
        if isinstance(fmt, dict) and isinstance(fmt.get("url"), str):
            return fmt["url"]
    return None


def _real_ydl(options: dict) -> Any:
    from yt_dlp import YoutubeDL

    return YoutubeDL(options)


def _downloaded_path(info: Any) -> str | None:
    if not isinstance(info, dict):
        return None
    for download in info.get("requested_downloads") or []:
        if isinstance(download, dict) and download.get("filepath"):
            return download["filepath"]
    return info.get("filepath")


def classify(error: BaseException) -> SourceError:
    """Maps a yt-dlp failure to a protocol error. `not_found` only when YouTube
    explicitly says the track can't be played; refusals are `blocked`."""
    chain = list(_exception_chain(error))
    message = " ".join(str(getattr(e, "orig_msg", None) or e) for e in chain).lower()

    try:
        from yt_dlp.networking.exceptions import HTTPError, TransportError
        from yt_dlp.utils import GeoRestrictedError
    except ImportError:  # pragma: no cover - yt-dlp is a dependency
        HTTPError = TransportError = GeoRestrictedError = ()  # type: ignore[assignment]

    first_line = _first_line(chain[-1] if chain else error)
    for e in chain:
        if isinstance(e, GeoRestrictedError):
            return NotFound(f"not available in your region: {first_line}")
        if isinstance(e, HTTPError) and getattr(e, "status", None) in (403, 429):
            return Blocked(f"YouTube refused the download (HTTP {e.status})")
    if any(hint in message for hint in _BLOCKED_HINTS):
        return Blocked(f"YouTube is blocking playback: {first_line}")
    if any(hint in message for hint in _NOT_FOUND_HINTS):
        return NotFound(f"track is not available: {first_line}")
    if "sign in" in message:  # any other sign-in requirement: refusal, not absence
        return Blocked(f"YouTube requires sign-in: {first_line}")
    if any(isinstance(e, (TransportError, socket.timeout, TimeoutError, ConnectionError)) for e in chain) or any(
        hint in message for hint in _NETWORK_HINTS
    ):
        return NetworkError(f"could not download from YouTube: {first_line}")
    if "requested format is not available" in message:
        return NotFound("no playable audio format for this track")
    return SourceError(f"audio download failed: {first_line}")


def _exception_chain(error: BaseException):
    """The error plus everything it wraps (yt-dlp nests: DownloadError -> ExtractorError -> cause)."""
    seen: set[int] = set()
    stack: list[Any] = [error]
    while stack:
        e = stack.pop(0)
        if not isinstance(e, BaseException) or id(e) in seen:
            continue
        seen.add(id(e))
        yield e
        exc_info = getattr(e, "exc_info", None)
        if isinstance(exc_info, tuple) and len(exc_info) > 1:
            stack.append(exc_info[1])
        stack.extend([getattr(e, "cause", None), e.__cause__, e.__context__])


def _first_line(e: BaseException) -> str:
    text = str(getattr(e, "orig_msg", None) or e).strip()
    text = re.sub(r"^(ERROR:\s*)?(\[[^\]]+\]\s*)?([A-Za-z0-9_-]{11}:\s*)?", "", text)
    return (text.splitlines() or [type(e).__name__])[0][:300]
