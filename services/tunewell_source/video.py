"""A song's video, to watch for a moment while the audio keeps playing.

The audio is untouched: the app shows the video muted and keeps it in step with the audio.
Nothing is downloaded or cached. The local stream server passes YouTube's video through
(http://127.0.0.1:<port>/v/<token>), byte range by byte range, so the player can start
anywhere in an hour-long podcast at once.

Low resolution on purpose (at most 480p, H.264 first: every web view decodes it, often in
hardware): it's for glancing at pictures, and keeps the data used low.
"""

from __future__ import annotations

import secrets
import sys
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator

from .audio import AudioFetcher, _selected_url, validate
from .errors import NotFound, SourceError

VIDEO_FORMAT = (
    "bestvideo[height<=480][vcodec^=avc1]/bestvideo[height<=480][ext=webm]/bestvideo[height<=480]"
    "/best[height<=480]/worstvideo"
)
# YouTube serves big files in pieces; larger single requests get throttled (yt-dlp uses the same size).
UPSTREAM_CHUNK = 10 * 1024 * 1024
READ_SIZE = 64 * 1024
TIMEOUT_SECONDS = 10


@dataclass
class RemoteVideo:
    """A video stream on YouTube's servers, served to the player through the local server."""

    candidates: list[str]
    headers: dict[str, str]
    size: int | None
    mime: str
    width: int | None = None
    height: int | None = None
    token: str = field(default_factory=lambda: secrets.token_urlsafe(24))


def resolve_video(fetcher: AudioFetcher, source_id: str, dest_dir: str) -> RemoteVideo:
    """Asks YouTube for the video stream (no download) and orders its servers by reachability."""
    basename = f"youtube-{source_id}"  # never written: the video isn't downloaded
    validate(source_id, dest_dir, basename)
    with fetcher.session(dest_dir, basename, fmt=VIDEO_FORMAT) as ydl:
        resolved = fetcher.resolve(ydl, source_id, site="https://www.youtube.com")
    info = resolved.info
    selected = next((f for f in info.get("requested_formats") or [info] if isinstance(f, dict) and f.get("url")), None)
    if not resolved.url or selected is None or selected.get("vcodec") in (None, "none"):
        raise NotFound("this song has no video")
    ext = (selected.get("ext") or "mp4").lower()
    print(f"video: {source_id}: {selected.get('format_id')} {selected.get('vcodec')} {selected.get('height')}p", file=sys.stderr)
    return RemoteVideo(
        candidates=resolved.candidates or [resolved.url],
        headers={k: v for k, v in (selected.get("http_headers") or info.get("http_headers") or {}).items() if isinstance(v, str)},
        size=resolved.size_bytes,
        mime="video/webm" if ext == "webm" else "video/mp4",
        width=selected.get("width") if isinstance(selected.get("width"), int) else None,
        height=selected.get("height") if isinstance(selected.get("height"), int) else None,
    )


Opener = Callable[[str, dict[str, str]], Any]


def _open_upstream(url: str, headers: dict[str, str]) -> Any:
    import requests

    response = requests.get(url, headers=headers, stream=True, timeout=TIMEOUT_SECONDS)
    response.raise_for_status()
    return response


def read_range(video: RemoteVideo, start: int, end: int | None, opener: Opener = _open_upstream) -> Iterator[bytes]:
    """Bytes start..end (inclusive; None: to the end) of the video, fetched in pieces from the
    first server that answers. Stops when the player stops reading (the generator is closed)."""
    position = start
    servers = list(video.candidates)
    while end is None or position <= end:
        piece_end = position + UPSTREAM_CHUNK - 1
        if end is not None:
            piece_end = min(piece_end, end)
        if video.size is not None:
            piece_end = min(piece_end, video.size - 1)
            if position >= video.size:
                return
        response = None
        while servers:
            try:
                response = opener(servers[0], {**video.headers, "Range": f"bytes={position}-{piece_end}"})
                break
            except Exception as e:  # this server failed: the next one (servers are tried in order)
                print(f"video: {type(e).__name__} from a server, trying the next", file=sys.stderr)
                servers.pop(0)
        if response is None:
            raise SourceError("couldn't reach YouTube's video servers")
        received = 0
        try:
            for chunk in response.iter_content(READ_SIZE):
                if chunk:
                    received += len(chunk)
                    position += len(chunk)
                    yield chunk
        finally:
            response.close()
        if received == 0:
            return  # the end of the video (size unknown), or the server sent nothing
