"""Play while downloading.

open_stream() resolves a track (seconds), starts the download in a background
thread, and returns a local URL. A small HTTP server on 127.0.0.1 serves that
URL from the file as it grows, so playback starts long before the download
finishes. A finished file is served directly (replays are instant).

The server binds to localhost only, and every stream gets an unguessable token.
"""

from __future__ import annotations

import os
import re
import secrets
import sys
import threading
import time
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from .audio import QUALITY_FORMATS, AudioFetcher, file_key, find_complete, mime_type, validate
from .errors import InvalidRequest, SourceError
from .video import RemoteVideo, read_range, resolve_video

CHUNK = 64 * 1024
POLL_SECONDS = 0.05
STALL_SECONDS = 30  # give up on a client if the download makes no progress this long
MAX_STREAMS = 16
_TOKEN_PATH = re.compile(r"^/s/([A-Za-z0-9_-]{16,64})$")
_VIDEO_PATH = re.compile(r"^/v/([A-Za-z0-9_-]{16,64})$")
MAX_VIDEOS = 4
# A song fetched ahead with a time limit: a little past it, so the start plays through
# while the rest downloads. Bitrate assumed when the size or length isn't known (~192 kbps).
PREFETCH_MARGIN_SECONDS = 5
ASSUMED_BYTES_PER_SECOND = 24_000
MIN_PREFETCH_BYTES = 256 * 1024
PREFETCH_BLOCK_BYTES = 64 * 1024


class Stream:
    """One track's audio: a finished file, or a .part file that a download is growing."""

    def __init__(self, final_path: str, size: int | None, *, complete: bool) -> None:
        self.token = secrets.token_urlsafe(24)
        self.final_path = final_path
        self.part_path = final_path + ".part"
        self.size = size
        self.mime = mime_type(final_path)
        self.complete = threading.Event()
        self.cancelled = threading.Event()
        self.error: str | None = None
        # Fetched ahead with a limit: the download stops after `limit` bytes (paused) until
        # the song is played (resumed) or something else is (cancelled).
        self.limit: int | None = None
        self.paused = threading.Event()
        self.resumed = threading.Event()
        if complete:
            self.complete.set()

    def play_through(self) -> None:
        """The song is being played: download the rest."""
        self.limit = None
        self.resumed.set()

    @property
    def failed(self) -> bool:
        return self.error is not None or self.cancelled.is_set()

    def available(self) -> int:
        """Bytes that can be read right now."""
        for path in (self.final_path, self.part_path):
            try:
                return os.path.getsize(path)
            except OSError:
                continue
        return 0

    def read(self, offset: int, length: int) -> bytes:
        # Open per read and close at once: holding the file open would block
        # yt-dlp's final .part -> file rename on Windows.
        for path in (self.final_path, self.part_path):
            try:
                with open(path, "rb") as f:
                    f.seek(offset)
                    return f.read(length)
            except FileNotFoundError:
                continue  # mid-rename: try the other name
        return b""

    def wait_until_complete(self, timeout: float) -> bool:
        deadline = time.monotonic() + timeout
        while not self.complete.wait(POLL_SECONDS):
            if self.failed or time.monotonic() > deadline:
                return False
        return True


def parse_range(header: str | None, size: int) -> tuple[int, int] | None | str:
    """Parses a Range header against a known size.

    Returns (start, end) inclusive, None for "no range" (whole file), or "invalid"
    for an unsatisfiable range. Only the first range of a multi-range request is used.
    """
    if not header:
        return None
    match = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*(,.*)?", header)
    if not match or (match.group(1) == "" and match.group(2) == ""):
        return None
    first, last = match.group(1), match.group(2)
    if first == "":  # suffix: the last N bytes
        length = int(last)
        if length == 0:
            return "invalid"
        return max(0, size - length), size - 1
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if start >= size or end < start:
        return "invalid"
    return start, end


class StreamServer:
    """Serves registered streams at http://127.0.0.1:<port>/s/<token>."""

    def __init__(self) -> None:
        self._streams: OrderedDict[str, Stream] = OrderedDict()
        self._videos: OrderedDict[str, RemoteVideo] = OrderedDict()
        self._lock = threading.Lock()
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                server._serve(self, body=True)

            def do_HEAD(self) -> None:
                server._serve(self, body=False)

            def log_message(self, *args: Any) -> None:
                pass  # one line per request is noise; errors are reported separately

        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._httpd.daemon_threads = True
        threading.Thread(target=self._httpd.serve_forever, name="stream-server", daemon=True).start()

    @property
    def port(self) -> int:
        return self._httpd.server_address[1]

    def add(self, stream: Stream) -> str:
        with self._lock:
            self._streams[stream.token] = stream
            # Forget the oldest finished/failed streams; never one still downloading.
            while len(self._streams) > MAX_STREAMS:
                old = next((t for t, s in self._streams.items() if s.complete.is_set() or s.failed), None)
                if old is None:
                    break
                del self._streams[old]
        return self.url_for(stream)

    def add_video(self, video: RemoteVideo) -> str:
        """Serves a video from YouTube's servers at /v/<token> (the last few stay available)."""
        with self._lock:
            self._videos[video.token] = video
            while len(self._videos) > MAX_VIDEOS:
                self._videos.popitem(last=False)
        return f"http://127.0.0.1:{self.port}/v/{video.token}"

    def url_for(self, stream: Stream) -> str:
        return f"http://127.0.0.1:{self.port}/s/{stream.token}"

    def active_downloads(self) -> list[Stream]:
        with self._lock:
            return [s for s in self._streams.values() if not s.complete.is_set() and not s.failed]

    def busy_downloads(self) -> list[Stream]:
        """Downloads using the network now (a prefetch stopped at its limit isn't)."""
        return [s for s in self.active_downloads() if not s.paused.is_set()]

    def close(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()

    def _serve(self, request: BaseHTTPRequestHandler, body: bool) -> None:
        video = _VIDEO_PATH.match(request.path)
        if video:
            with self._lock:
                remote = self._videos.get(video.group(1))
            if remote is None:
                request.send_error(404)
            else:
                self._serve_video(request, remote, body)
            return
        match = _TOKEN_PATH.match(request.path)
        with self._lock:
            stream = self._streams.get(match.group(1)) if match else None
        if stream is None:
            request.send_error(404)
            return

        size = stream.size
        if size is None:  # unknown length: ranges impossible until the file is complete
            if not stream.wait_until_complete(timeout=180):
                request.send_error(502, "audio download failed")
                return
            size = stream.available()

        byte_range = parse_range(request.headers.get("Range"), size)
        if byte_range == "invalid":
            request.send_response(416)
            request.send_header("Content-Range", f"bytes */{size}")
            request.send_header("Content-Length", "0")
            request.end_headers()
            return
        start, end = byte_range if isinstance(byte_range, tuple) else (0, size - 1)

        request.send_response(206 if byte_range else 200)
        request.send_header("Content-Type", stream.mime)
        request.send_header("Accept-Ranges", "bytes")
        request.send_header("Content-Length", str(end - start + 1))
        if byte_range:
            request.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        request.send_header("Cache-Control", "no-store")
        request.end_headers()
        if not body:
            return

        position, last_progress = start, time.monotonic()
        try:
            while position <= end:
                available = stream.available()
                if available > position:
                    chunk = stream.read(position, min(CHUNK, available - position, end + 1 - position))
                    if chunk:
                        request.wfile.write(chunk)
                        position += len(chunk)
                        last_progress = time.monotonic()
                        continue
                # Waiting for the download to reach `position`.
                if stream.failed or (stream.complete.is_set() and stream.available() <= position):
                    return  # closing early tells the player the stream broke
                if time.monotonic() - last_progress > STALL_SECONDS:
                    print(f"stream: no progress for {STALL_SECONDS}s, giving up on a client", file=sys.stderr)
                    return
                time.sleep(POLL_SECONDS)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # the player seeked or moved on


    @staticmethod
    def _serve_video(request: BaseHTTPRequestHandler, video: RemoteVideo, body: bool) -> None:
        size = video.size
        byte_range = parse_range(request.headers.get("Range"), size) if size is not None else None
        if byte_range == "invalid":
            request.send_response(416)
            request.send_header("Content-Range", f"bytes */{size}")
            request.send_header("Content-Length", "0")
            request.end_headers()
            return
        start, end = byte_range if isinstance(byte_range, tuple) else (0, size - 1 if size is not None else None)
        request.send_response(206 if byte_range else 200)
        request.send_header("Content-Type", video.mime)
        request.send_header("Cache-Control", "no-store")
        if size is not None:
            request.send_header("Accept-Ranges", "bytes")
            request.send_header("Content-Length", str(end - start + 1))
        if byte_range:
            request.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        request.end_headers()
        if not body:
            return
        chunks = read_range(video, start, end)
        try:
            for chunk in chunks:
                request.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # the player seeked, or the video was closed
        except SourceError as e:
            print(f"video: {e}", file=sys.stderr)
        finally:
            chunks.close()


def _is_for(stream: Stream, dest_dir: str, basename: str) -> bool:
    """Whether a stream is for the same song (same folder, same identity in the name)."""
    folder, name = os.path.split(stream.final_path)
    same_folder = os.path.abspath(folder) == os.path.abspath(dest_dir)
    return same_folder and file_key(os.path.splitext(name)[0]) == file_key(basename)


def _prefetch_bytes(size: int | None, duration_ms: int | None, seconds: float) -> int | None:
    """About how many bytes hold the first `seconds` of a song (None: the whole song)."""
    wanted = seconds + PREFETCH_MARGIN_SECONDS
    if size and duration_ms:
        limit = int(size * wanted * 1000 / duration_ms)
    else:
        limit = int(ASSUMED_BYTES_PER_SECOND * wanted)
    limit = max(MIN_PREFETCH_BYTES, limit)
    return None if size and limit >= size else limit


class _Prefetch:
    """One song being fetched ahead of time (at most one at a time)."""

    def __init__(self, source_id: str, dest_dir: str, basename: str, max_seconds: float | None = None) -> None:
        self.args = (source_id, dest_dir, basename)
        self.max_seconds = max_seconds  # only this much is fetched until it's played
        self.cancelled = False
        self.started = False  # its lookup has begun (in the background)
        self.stream: Stream | None = None  # set once its download is registered
        self.settled = threading.Event()  # lookup finished (stream set, failed, or cancelled)

    def is_for(self, dest_dir: str, basename: str) -> bool:
        _, d, b = self.args
        return os.path.abspath(d) == os.path.abspath(dest_dir) and file_key(b) == file_key(basename)


#: Songs whose chapters are kept (the app keeps its own copy of what it shows).
CHAPTERS_KEPT = 50


def chapters_of(info: Any) -> list[dict[str, Any]]:
    """yt-dlp's chapters as [{startSec, title}], in order; none for fewer than two."""
    raw = info.get("chapters") if isinstance(info, dict) else None
    out = []
    for c in raw or []:
        if isinstance(c, dict) and isinstance(c.get("start_time"), (int, float)) and isinstance(c.get("title"), str) and c["title"].strip():
            out.append({"startSec": round(float(c["start_time"]), 1), "title": c["title"].strip()})
    out.sort(key=lambda c: c["startSec"])
    return out if len(out) >= 2 else []


class StreamService:
    """The protocol-facing side: open_stream(source_id, dest_dir, basename)."""

    def __init__(self, fetcher: AudioFetcher | None = None) -> None:
        self._fetcher = fetcher or AudioFetcher()
        self._server: StreamServer | None = None
        self._lock = threading.Lock()
        self._prefetch: _Prefetch | None = None
        self._downloads = _DownloadQueue(self)
        #: The quality songs are played (and fetched ahead) in; offline downloads are always "high".
        self._quality = "high"
        #: Chapters of the songs resolved lately (from yt-dlp), by source id, oldest first.
        self._chapters: dict[str, list[dict[str, Any]]] = {}

    def chapters(self, source_id: str) -> dict[str, Any]:
        """A song's chapters as found when it was last fetched: {chapters: [{startSec, title}]},
        or null when it hasn't been fetched since the app started."""
        found = self._chapters.get(source_id) if isinstance(source_id, str) else None
        return {"chapters": found}

    def _keep_chapters(self, source_id: str, info: Any) -> None:
        chapters = chapters_of(info)
        self._chapters.pop(source_id, None)
        self._chapters[source_id] = chapters
        while len(self._chapters) > CHAPTERS_KEPT:
            self._chapters.pop(next(iter(self._chapters)))

    def audio_quality(self, quality: str) -> dict[str, Any]:
        """Sets the quality songs are played in from now on: "high", "normal" or "low"."""
        if quality not in QUALITY_FORMATS:
            raise InvalidRequest("quality must be high, normal or low")
        if quality != self._quality:
            print(f"stream: songs play in {quality} quality from now on", file=sys.stderr)
        self._quality = quality
        return {"quality": quality}

    def downloads(self, action: str, dest_dir: str = "", items: list | None = None) -> dict[str, Any]:
        """Songs to keep for offline listening (e.g. a whole playlist), downloaded one at a
        time in the background: "add" (items: [{source_id, basename}]), "status", "cancel"."""
        if action == "add":
            for item in items or []:
                validate(item.get("source_id"), dest_dir, item.get("basename"))
            os.makedirs(dest_dir, exist_ok=True)
            self._downloads.add(dest_dir, [(i["source_id"], i["basename"]) for i in items or []])
        elif action == "cancel":
            self._downloads.cancel()
        elif action != "status":
            raise InvalidRequest(f"unknown downloads action: {action!r}")
        return self._downloads.status()

    def server(self) -> StreamServer:
        # Created on first use, so only the process that streams opens a port.
        with self._lock:
            if self._server is None:
                self._server = StreamServer()
            return self._server

    def open_stream(self, source_id: str, dest_dir: str, basename: str) -> dict[str, Any]:
        validate(source_id, dest_dir, basename)
        os.makedirs(dest_dir, exist_ok=True)
        server = self.server()

        existing = find_complete(dest_dir, basename)
        if existing:
            stream = Stream(existing, os.path.getsize(existing), complete=True)
            return self._result(server.add(stream), stream, cached=True, duration_ms=None)

        # A prefetch of this very song: wait for its lookup and share its download.
        # A prefetch of anything else: cancel it, this song needs the bandwidth.
        pending = self._take_prefetch()
        if pending is not None and pending.is_for(dest_dir, basename) and pending.started:
            pending.settled.wait(timeout=60)
            if pending.stream is not None and not pending.stream.failed:
                # It plays from what's there while the rest downloads, with all the bandwidth.
                pending.stream.play_through()
                for other in server.active_downloads():
                    if other is not pending.stream:
                        other.cancelled.set()
                return self._result(server.url_for(pending.stream), pending.stream, cached=False, duration_ms=None)
        elif pending is not None:
            self._cancel_prefetch(pending)

        # Already downloading this track (played again before it finished): share it.
        for active in server.active_downloads():
            if _is_for(active, dest_dir, basename):
                active.play_through()
                return self._result(server.url_for(active), active, cached=False, duration_ms=None)

        # One download at a time: the newest track gets all the bandwidth (this also
        # cancels a prefetch of some other song). A cancelled download leaves its .part
        # file, which yt-dlp resumes if the track is played again.
        for other in server.active_downloads():
            other.cancelled.set()

        stream, url, duration_ms = self._start_download(server, source_id, dest_dir, basename)
        return self._result(url, stream, cached=False, duration_ms=duration_ms)

    def open_video(self, source_id: str, dest_dir: str) -> dict[str, Any]:
        """The song's video (muted, shown alongside the audio): a local URL, nothing downloaded."""
        os.makedirs(dest_dir, exist_ok=True)
        video = resolve_video(self._fetcher, source_id, dest_dir)
        url = self.server().add_video(video)
        return {"url": url, "mime": video.mime, "width": video.width, "height": video.height}

    def prefetch(self, source_id: str, dest_dir: str, basename: str, max_seconds: float | None = None) -> dict[str, Any]:
        """Fetches a song that will probably play next, so it can start instantly.

        Returns at once; the lookup and download happen in the background. Never
        competes with playback: while another download is running, it waits for it to
        finish. Playing this song later shares the download; playing a different song
        cancels it. A newer prefetch replaces an older one.

        `max_seconds`: fetch only about the song's start (it may well be skipped); the
        download stops there and goes on when the song is played.
        """
        validate(source_id, dest_dir, basename)
        if max_seconds is not None and (isinstance(max_seconds, bool) or not isinstance(max_seconds, (int, float)) or max_seconds <= 0):
            raise InvalidRequest("max_seconds must be a positive number")
        os.makedirs(dest_dir, exist_ok=True)
        server = self.server()
        if find_complete(dest_dir, basename):
            return {"status": "cached"}
        if any(_is_for(a, dest_dir, basename) for a in server.active_downloads()):
            return {"status": "downloading"}
        with self._lock:
            if self._prefetch is not None and self._prefetch.is_for(dest_dir, basename):
                return {"status": "queued"}
            old, self._prefetch = self._prefetch, _Prefetch(source_id, dest_dir, basename, max_seconds)
        if old is not None:
            self._cancel_prefetch(old)
        return {"status": "started" if self._start_waiting_prefetch() else "queued"}

    def _take_prefetch(self) -> "_Prefetch | None":
        with self._lock:
            pending, self._prefetch = self._prefetch, None
        return pending

    def _cancel_prefetch(self, pending: "_Prefetch") -> None:
        pending.cancelled = True
        if pending.stream is not None:
            pending.stream.cancelled.set()

    def _start_waiting_prefetch(self) -> bool:
        """Starts the queued prefetch if nothing else is downloading. Returns whether it started."""
        server = self.server()
        with self._lock:
            pending = self._prefetch
            if pending is None or pending.started or server.busy_downloads():
                return False
            pending.started = True

        def run() -> None:
            try:
                if not pending.cancelled:
                    stream, _, _ = self._start_download(
                        server, *pending.args, on_ready=lambda st: setattr(pending, "stream", st), limit_seconds=pending.max_seconds
                    )
                    if pending.cancelled:
                        stream.cancelled.set()
            except Exception as e:  # a failed prefetch only means the song loads normally later
                print(f"stream: prefetch failed: {e}", file=sys.stderr)
            finally:
                pending.settled.set()
                with self._lock:
                    if self._prefetch is pending and pending.stream is None:
                        self._prefetch = None

        threading.Thread(target=run, name=f"prefetch-{pending.args[0]}", daemon=True).start()
        return True

    def _start_download(
        self,
        server: StreamServer,
        source_id: str,
        dest_dir: str,
        basename: str,
        on_ready: Any = None,
        limit_seconds: float | None = None,
        quality: str | None = None,
    ) -> tuple[Stream, str, int | None]:
        """Resolves the song and downloads it in the background; returns its stream and URL.
        `limit_seconds`: stop after about that much of the song until it's played.
        `quality`: the format's quality (default: the one set for playing)."""
        holder: dict[str, Stream] = {}

        def check_cancel(progress: dict) -> None:
            stream = holder.get("stream")
            if stream is None:
                return
            from yt_dlp.utils import DownloadCancelled

            if stream.cancelled.is_set():
                raise DownloadCancelled()
            limit = stream.limit
            if limit is not None and (progress.get("downloaded_bytes") or 0) >= limit and not stream.resumed.is_set():
                # Enough of the start: wait here (the connection is resumed, or retried, later).
                stream.paused.set()
                print(f"stream: fetched the start of {basename} ({stream.available()} bytes); the rest when it plays", file=sys.stderr)
                while not stream.resumed.wait(POLL_SECONDS):
                    if stream.cancelled.is_set():
                        raise DownloadCancelled()
                stream.paused.clear()

        fmt = QUALITY_FORMATS[quality or self._quality]
        session = self._fetcher.session(dest_dir, basename, progress_hook=check_cancel, fmt=fmt)
        ydl = session.__enter__()
        if limit_seconds is not None and isinstance(getattr(ydl, "params", None), dict):
            # yt-dlp reads ever larger blocks (up to megabytes, a whole song on a fast line)
            # and reports progress after each: small fixed ones let it stop near the limit.
            ydl.params["buffersize"] = PREFETCH_BLOCK_BYTES
            ydl.params["noresizebuffer"] = True
        try:
            resolved = self._fetcher.resolve(ydl, source_id)
        except BaseException:
            session.__exit__(*sys.exc_info())
            raise
        self._keep_chapters(source_id, resolved.info)
        if os.path.dirname(resolved.final_path) != os.path.abspath(dest_dir):
            session.__exit__(None, None, None)
            raise SourceError("audio would be written outside the destination folder")

        stream = Stream(resolved.final_path, resolved.size_bytes, complete=False)
        if limit_seconds is not None:
            stream.limit = _prefetch_bytes(resolved.size_bytes, resolved.duration_ms, limit_seconds)
        holder["stream"] = stream
        url = server.add(stream)
        if on_ready is not None:
            on_ready(stream)
        threading.Thread(
            target=self._download, args=(session, ydl, resolved, stream), name=f"download-{source_id}", daemon=True
        ).start()
        return stream, url, resolved.duration_ms

    def _download(self, session: Any, ydl: Any, resolved: Any, stream: Stream) -> None:
        try:
            self._fetcher.download(ydl, resolved)
            if stream.available() == 0:
                raise SourceError("download finished but no audio file was written")
            stream.complete.set()
        except BaseException as e:  # record why, so the server stops waiting
            stream.error = "cancelled" if stream.cancelled.is_set() else str(e)
            if not stream.cancelled.is_set():
                print(f"stream: download failed: {e}", file=sys.stderr)
        finally:
            try:
                session.__exit__(None, None, None)
            except Exception:
                pass
            # Hand the bandwidth to a song waiting to be prefetched.
            self._start_waiting_prefetch()

    def _is_busy(self, server: StreamServer) -> bool:
        """Playback (or the song queued to play next) is using the network."""
        with self._lock:
            waiting_prefetch = self._prefetch is not None and not self._prefetch.started
        return waiting_prefetch or bool(server.busy_downloads())

    @staticmethod
    def _result(url: str, stream: Stream, *, cached: bool, duration_ms: int | None) -> dict[str, Any]:
        return {"url": url, "sizeBytes": stream.size, "mime": stream.mime, "cached": cached, "durationMs": duration_ms}


class _DownloadQueue:
    """Songs to keep for offline listening, downloaded one at a time in the background.

    Playback always comes first: a song waits while anything else is downloading (the song
    playing, or the next one being fetched ahead). Playing a song from the queue while it
    downloads shares the download; playing another song interrupts it, and it's tried again
    afterwards (yt-dlp resumes the .part file). Finished files land in the cache folder like
    any played song, so the app's cache rules apply to them.
    """

    WAIT_SECONDS = 1.0

    def __init__(self, service: StreamService) -> None:
        self._service = service
        self._lock = threading.Lock()
        self._pending: list[tuple[str, str, str]] = []  # (dest_dir, source_id, basename)
        self._current: tuple[str, str, str] | None = None
        self._stream: Stream | None = None
        self._worker: threading.Thread | None = None
        self._generation = 0  # bumped by cancel(): the worker drops what it was doing
        self._done = 0
        self._failed = 0

    def add(self, dest_dir: str, items: list[tuple[str, str]]) -> None:
        with self._lock:
            if not self._pending and self._current is None:
                self._done = self._failed = 0  # a new batch
            queued = {(d, b) for d, _, b in self._pending} | ({(self._current[0], self._current[2])} if self._current else set())
            for source_id, basename in items:
                if (dest_dir, basename) not in queued and not find_complete(dest_dir, basename):
                    self._pending.append((dest_dir, source_id, basename))
                    queued.add((dest_dir, basename))
            if self._pending and (self._worker is None or not self._worker.is_alive()):
                self._worker = threading.Thread(target=self._run, name="downloads", daemon=True)
                self._worker.start()

    def cancel(self) -> None:
        with self._lock:
            self._pending.clear()
            self._generation += 1
            stream = self._stream
        if stream is not None:
            stream.cancelled.set()

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "pending": len(self._pending) + (1 if self._current else 0),
                "done": self._done,
                "failed": self._failed,
            }

    def _run(self) -> None:
        while True:
            with self._lock:
                if not self._pending:
                    self._worker = None
                    return
                item = self._current = self._pending.pop(0)
                generation = self._generation
            outcome = self._download(item, generation)
            with self._lock:
                self._current = self._stream = None
                if generation != self._generation:
                    continue  # cancelled
                if outcome == "done":
                    self._done += 1
                elif outcome == "interrupted":
                    self._pending.insert(0, item)  # playback needed the network: try again after
                else:
                    self._failed += 1

    def _cancelled(self, generation: int) -> bool:
        with self._lock:
            return generation != self._generation

    def _download(self, item: tuple[str, str, str], generation: int) -> str:
        dest_dir, source_id, basename = item
        server = self._service.server()
        while self._service._is_busy(server):
            if self._cancelled(generation):
                return "cancelled"
            time.sleep(self.WAIT_SECONDS)
        if find_complete(dest_dir, basename):
            return "done"  # played (and so downloaded) in the meantime
        try:
            # Kept for offline listening: the best quality, whatever playing uses.
            stream, _, _ = self._service._start_download(server, source_id, dest_dir, basename, quality="high")
        except Exception as e:
            print(f"downloads: {basename}: {e}", file=sys.stderr)
            return "failed"
        with self._lock:
            self._stream = stream
        if self._cancelled(generation):
            stream.cancelled.set()
        while not stream.complete.wait(self.WAIT_SECONDS):
            if stream.error is not None:  # the download thread has finished, without the song
                break
        if stream.complete.is_set():
            return "done"
        return "interrupted" if stream.cancelled.is_set() else "failed"
