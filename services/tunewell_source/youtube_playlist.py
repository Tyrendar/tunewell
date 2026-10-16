"""Reading public YouTube / YouTube Music playlists, for importing them as local playlists.

Uses yt-dlp's playlist reader (not ytmusicapi): it reads big playlists page by page, which
gives real progress, and marks private/deleted videos. Each video's artist is its channel
(with "- Topic" / "VEVO" removed), so artist pages for imported songs are found by name.

The protocol answers each request once, so a read runs as a background job: `start` returns
a job id, `status` reports progress (and, when finished, the songs), `cancel` stops it.
"""

from __future__ import annotations

import re
import sys
import threading
import time
import uuid
from typing import Any, Callable, Iterable
from urllib.parse import parse_qs, urlparse

from .errors import InvalidRequest, NetworkError, NotFound, SourceError
from .youtube import _channel_name, _track, clean_video_title

_PLAYLIST_ID = re.compile(r"^[A-Za-z0-9_-]{12,64}$")
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
# Prefixes of public playlist ids: playlists, album playlists, mixes, channel uploads.
_PUBLIC_PREFIXES = ("PL", "OLAK5uy_", "RD", "UU", "FL", "PU")
# Personal lists that YouTube never shows to apps without signing in.
_PRIVATE_LISTS = {"LL": "Liked videos", "WL": "Watch later", "LM": "Liked music"}

MAX_ITEMS = 10_000  # same limit as an import
FINISHED_JOBS_KEPT = 5

_UNAVAILABLE_TITLES = {"[private video]": "private", "[deleted video]": "deleted", "[unavailable video]": "unavailable"}
_UNAVAILABLE = {"private": "private", "needs_auth": "needs signing in", "subscriber_only": "members only", "premium_only": "YouTube Premium only"}


def playlist_id_from(text: Any) -> str:
    """The playlist id in a link (or a bare id); InvalidRequest with a reason otherwise."""
    if not isinstance(text, str) or not text.strip():
        raise InvalidRequest("Paste the link of a YouTube playlist.")
    value = text.strip()
    found: str | None = None
    if "youtube.com" in value or "youtu.be" in value:
        url = urlparse(value if "://" in value else f"https://{value}")
        if (url.hostname or "").lower() not in _HOSTS:
            raise InvalidRequest("That isn't a YouTube link.")
        found = (parse_qs(url.query).get("list") or [None])[0]
        if found is None:
            raise InvalidRequest("That link is to a single video, not a playlist.")
    elif value.startswith(_PUBLIC_PREFIXES) or value in _PRIVATE_LISTS:
        found = value
    if found and found.startswith("VL"):  # YouTube Music's prefix for playlist pages
        found = found[2:]
    if found in _PRIVATE_LISTS:
        raise InvalidRequest(f"Your {_PRIVATE_LISTS[found]} list is private: YouTube only shows it when you're signed in.")
    if not found or not _PLAYLIST_ID.match(found):
        raise InvalidRequest("That isn't a YouTube playlist link.")
    return found


def normalize_entry(entry: Any) -> tuple[dict[str, Any] | None, str | None]:
    """One playlist entry -> (track, None), or (None, why it can't be imported)."""
    if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not _VIDEO_ID.match(entry["id"]):
        return None, "not a video"
    title = (entry.get("title") or "").strip()
    marker = _UNAVAILABLE_TITLES.get(title.lower())
    if marker:
        return None, marker
    if entry.get("availability") in _UNAVAILABLE:
        return None, _UNAVAILABLE[entry["availability"]]
    if entry.get("live_status") == "is_live":
        return None, "a live stream"
    if entry.get("live_status") == "is_upcoming":
        return None, "not released yet"
    if not title:
        return None, "no title"
    channel = (entry.get("channel") or entry.get("uploader") or "").strip()
    name = _channel_name(channel)
    # An "Artist - Topic" channel id is the artist's own; other channels may not have an artist page.
    channel_id = entry.get("channel_id") if channel.endswith(" - Topic") else None
    refs = [{"name": name, "id": channel_id}] if name else []
    return (
        _track(
            video_id=entry["id"],
            title=clean_video_title(title, [name] if name else []),
            artist_refs=refs,
            album=None,
            seconds=entry.get("duration") if isinstance(entry.get("duration"), (int, float)) else None,
            # Some listings (e.g. a Mix) come without thumbnails: every video has this one.
            thumbnails=entry.get("thumbnails") or [{"url": f"https://i.ytimg.com/vi/{entry['id']}/hqdefault.jpg", "width": 480, "height": 360}],
        ),
        None,
    )


def _largest(thumbnails: Any) -> str | None:
    best = None
    for t in thumbnails or []:
        if isinstance(t, dict) and t.get("url"):
            size = (t.get("width") or 0) * (t.get("height") or 0)
            if best is None or size > best[0]:
                best = (size, t["url"])
    return best[1] if best else None


def classify_playlist_error(error: BaseException) -> SourceError:
    """yt-dlp's playlist failures, in playlist terms."""
    from .audio import classify  # yt-dlp's error knowledge lives there

    text = str(error).lower()
    if "does not exist" in text or "playlist not found" in text:
        return NotFound("This playlist doesn't exist (or was deleted).")
    if "private" in text:
        return NotFound("This playlist is private.")
    general = classify(error)
    if isinstance(general, NetworkError):
        return NetworkError("Couldn't reach YouTube to read the playlist.")
    first_line = (str(error).splitlines() or [type(error).__name__])[0]
    return type(general)(f"Couldn't read the playlist: {first_line}")


def _read_with_ytdlp(playlist_id: str) -> dict[str, Any]:
    """The playlist's details, with `entries` as a lazy iterable (pages fetched as it's read)."""
    import yt_dlp

    from .ytdlp_log import YtDlpLogger

    # Warnings go to the log (why a playlist came back empty, for instance).
    options = {"quiet": True, "logger": YtDlpLogger(), "skip_download": True, "extract_flat": "in_playlist", "lazy_playlist": True}
    ydl = yt_dlp.YoutubeDL(options)
    # process=False: the entries come back unread, so reading them one by one gives progress.
    return follow_redirects(
        lambda url, ie_key=None: ydl.extract_info(url, download=False, process=False, ie_key=ie_key),
        f"https://www.youtube.com/playlist?list={playlist_id}",
    )


def follow_redirects(extract: Callable[..., dict[str, Any]], url: str, hops: int = 3) -> dict[str, Any]:
    """Some links (e.g. mixes) first answer with a pointer to the real playlist: follow it."""
    result = extract(url)
    for _ in range(hops):
        if not isinstance(result, dict) or result.get("_type") not in ("url", "url_transparent") or not result.get("url"):
            break
        result = extract(result["url"], ie_key=result.get("ie_key"))
    return result


class _Job:
    def __init__(self, playlist_id: str) -> None:
        self.id = uuid.uuid4().hex
        self.playlist_id = playlist_id
        self.state = "running"
        self.title: str | None = None
        self.description: str | None = None
        self.artwork_url: str | None = None
        self.total: int | None = None
        self.fetched = 0
        self.tracks: list[dict[str, Any]] = []
        self.skipped: list[dict[str, Any]] = []
        self.truncated = False
        self.error: SourceError | None = None
        self.cancelled = threading.Event()
        self.finished_at: float | None = None


class PlaylistJobs:
    """Background playlist reads, one per `start`."""

    def __init__(self, read: Callable[[str], dict[str, Any]] | None = None) -> None:
        self._read = read or _read_with_ytdlp
        self._jobs: dict[str, _Job] = {}
        self._lock = threading.Lock()

    def start(self, link: str) -> dict[str, Any]:
        job = _Job(playlist_id_from(link))
        with self._lock:
            self._jobs[job.id] = job
            self._forget_old()
        threading.Thread(target=self._run, args=(job,), name=f"playlist-{job.playlist_id}", daemon=True).start()
        return {"jobId": job.id, "playlistId": job.playlist_id}

    def status(self, job_id: str) -> dict[str, Any]:
        job = self._job(job_id)
        result: dict[str, Any] = {
            "state": job.state,
            "playlistId": job.playlist_id,
            "title": job.title,
            "description": job.description,
            "artworkUrl": job.artwork_url,
            "total": job.total,
            "fetched": job.fetched,
            "tracks": job.tracks if job.state == "done" else [],
            "skipped": job.skipped if job.state == "done" else [],
            "truncated": job.truncated,
            "error": {"code": job.error.code, "message": str(job.error)} if job.error else None,
        }
        return result

    def cancel(self, job_id: str) -> None:
        self._job(job_id).cancelled.set()

    def _job(self, job_id: Any) -> _Job:
        with self._lock:
            job = self._jobs.get(job_id) if isinstance(job_id, str) else None
        if job is None:
            raise InvalidRequest("unknown playlist job")
        return job

    def _forget_old(self) -> None:
        finished = sorted((j for j in self._jobs.values() if j.finished_at), key=lambda j: j.finished_at or 0)
        for job in finished[:-FINISHED_JOBS_KEPT]:
            del self._jobs[job.id]

    def _run(self, job: _Job) -> None:
        try:
            info = self._read(job.playlist_id) or {}
            job.title = (info.get("title") or "").strip() or None
            job.description = (info.get("description") or "").strip() or None
            job.artwork_url = _largest(info.get("thumbnails"))
            count = info.get("playlist_count")
            job.total = count if isinstance(count, int) and count > 0 else None
            entries: Iterable[Any] = info.get("entries") or []
            for position, entry in enumerate(entries, start=1):
                if job.cancelled.is_set():
                    job.state = "cancelled"
                    return
                if position > MAX_ITEMS:
                    job.truncated = True
                    break
                track, reason = normalize_entry(entry)
                if track is not None:
                    job.tracks.append(track)
                else:
                    title = (entry.get("title") if isinstance(entry, dict) else None) or f"item {position}"
                    job.skipped.append({"position": position, "title": title, "reason": reason})
                job.fetched = position
            job.state = "cancelled" if job.cancelled.is_set() else "done"
        except SourceError as e:
            job.error, job.state = e, "failed"
        except Exception as e:  # yt-dlp errors arrive while reading pages, too
            job.error, job.state = classify_playlist_error(e), "failed"
            print(f"youtube playlist {job.playlist_id}: {e}", file=sys.stderr)
        finally:
            job.finished_at = time.monotonic()
