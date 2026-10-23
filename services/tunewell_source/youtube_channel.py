"""YouTube channels that aren't (only) music: podcasts, audiobooks, video essays, ...

Read from YouTube itself (not YouTube Music, whose artist pages only exist for music
artists): a search for channels (yt-dlp), and a channel's uploads page by page, newest,
oldest or most popular first (youtube_uploads; yt-dlp's latest uploads if that fails).

    channel summary: {id, name, artworkUrl, subscribers, description}
    channel page:    summary + {uploads: [track + publishedAt], sort, more}
    more uploads:    {uploads, more}

`more` is the token for the next page (None at the end).

Upload dates are YouTube's "3 days ago" turned into a time (approximate), or None.
"""

from __future__ import annotations

import re
import sys
from itertools import islice
from typing import Any, Callable
from urllib.parse import quote_plus

from .errors import InvalidRequest, NetworkError, NotFound, SourceError
from .youtube import MAX_QUERY_LENGTH, _track, largest_thumbnail
from .youtube_uploads import SORTS, TOKEN, Uploads

CHANNEL_ID = re.compile(r"^UC[A-Za-z0-9_-]{22}$")
SEARCH_LIMIT = 12
UPLOADS_LIMIT = 30
# A link to a channel: /channel/UC..., /@handle, /c/name or /user/name (YouTube or YouTube Music).
_CHANNEL_LINK = re.compile(
    r"^(?:https?://)?(?:www\.|m\.|music\.)?youtube\.com/"
    r"(channel/UC[A-Za-z0-9_-]{22}|@[^/?#\s]{1,100}|c/[^/?#\s]{1,100}|user/[^/?#\s]{1,100})(?:[/?#].*)?$"
)
# YouTube's search page filtered to channels.
_CHANNELS_FILTER = "EgIQAg%3D%3D"

Reader = Callable[[str, int], dict[str, Any]]


def channel_url_from_link(text: Any) -> str | None:
    """The channel's address for a pasted channel link, or None for anything else."""
    if not isinstance(text, str):
        return None
    match = _CHANNEL_LINK.match(text.strip())
    return f"https://www.youtube.com/{match.group(1)}" if match else None


def read_with_ytdlp(url: str, limit: int) -> dict[str, Any]:
    """A YouTube page's list (search results or a channel tab), entries only, newest first."""
    options = {
        "quiet": True,
        "skip_download": True,
        "extract_flat": True,
        "playlistend": limit,
        # "3 days ago" -> an approximate upload time.
        "extractor_args": {"youtubetab": {"approximate_date": [""]}},
    }
    try:
        import yt_dlp

        from .ytdlp_log import YtDlpLogger

        options["logger"] = YtDlpLogger()
        return yt_dlp.YoutubeDL(options).extract_info(url, download=False) or {}
    except Exception as e:
        raise _error(e) from e


class YouTubeChannels:
    def __init__(self, read: Reader = read_with_ytdlp, uploads: Uploads | None = None) -> None:
        # Both injectable so tests can run without network access. Without `uploads` (tests),
        # a channel's latest uploads come from yt-dlp, one page only.
        self._read = read
        self._uploads = uploads

    def search(self, query: str, limit: int = SEARCH_LIMIT) -> list[dict[str, Any]]:
        if not isinstance(query, str) or not query.strip():
            raise InvalidRequest("query is empty")
        if len(query) > MAX_QUERY_LENGTH:
            raise InvalidRequest(f"query is longer than {MAX_QUERY_LENGTH} characters")
        link = channel_url_from_link(query)
        if link:
            return [summary_of(self._read(f"{link}/videos", 1))]
        url = f"https://www.youtube.com/results?search_query={quote_plus(query.strip())}&sp={_CHANNELS_FILTER}"
        entries = self._read(url, limit).get("entries") or []
        found = [c for c in (normalize_channel_result(e) for e in islice(entries, limit)) if c]
        return _unique_by_id(found)

    def get(self, channel_id: str, sort: str = "newest", limit: int = UPLOADS_LIMIT) -> dict[str, Any]:
        """The channel and the first page of its uploads in `sort` order (newest, oldest, popular)."""
        channel_id = _channel_id(channel_id)
        if sort not in SORTS:
            raise InvalidRequest(f"sort must be one of {', '.join(SORTS)}")
        if self._uploads is not None:
            try:
                found = self._uploads.first(channel_id, sort)
            except (NetworkError, NotFound):
                raise
            except SourceError as e:
                if sort != "newest":
                    raise
                print(f"youtube: channel {channel_id}: reading the page failed ({e}); asking yt-dlp", file=sys.stderr)
            else:
                page = found["summary"]
                ref = [{"name": page["name"], "id": page["id"]}]
                page["uploads"] = [u for u in (normalize_upload(e, ref) for e in found["uploads"]) if u]
                page["sort"] = sort
                page["more"] = found["more"]
                print(f"youtube: channel {page['name']!r}: {len(page['uploads'])} uploads ({sort})", file=sys.stderr)
                return page
        elif sort != "newest":
            raise SourceError("this channel's uploads can only be listed newest first")
        info = self._read(f"https://www.youtube.com/channel/{channel_id}/videos", limit)
        page = summary_of(info)
        page["id"] = info.get("channel_id") or channel_id
        ref = [{"name": page["name"], "id": page["id"]}]
        page["uploads"] = [u for u in (normalize_upload(e, ref) for e in islice(info.get("entries") or [], limit)) if u]
        page["sort"] = sort
        page["more"] = None  # yt-dlp's list can't be continued
        print(f"youtube: channel {page['name']!r}: {len(page['uploads'])} uploads", file=sys.stderr)
        return page

    def more(self, channel_id: str, name: str, token: str) -> dict[str, Any]:
        """The next page of a channel's uploads (`token`: the page before's `more`)."""
        channel_id = _channel_id(channel_id)
        if not isinstance(token, str) or not TOKEN.match(token):
            raise InvalidRequest("not a valid page token")
        if not isinstance(name, str) or not name.strip():
            raise InvalidRequest("the channel's name is missing")
        if self._uploads is None:
            raise SourceError("this channel's uploads can't be continued")
        found = self._uploads.next(token)
        ref = [{"name": name.strip(), "id": channel_id}]
        return {"uploads": [u for u in (normalize_upload(e, ref) for e in found["uploads"]) if u], "more": found["more"]}


def _channel_id(channel_id: Any) -> str:
    if not isinstance(channel_id, str) or not CHANNEL_ID.match(channel_id.strip()):
        raise InvalidRequest("not a valid YouTube channel id")
    return channel_id.strip()


def summary_of(info: dict[str, Any]) -> dict[str, Any]:
    """A channel tab (yt-dlp) -> channel summary."""
    channel_id = info.get("channel_id")
    name = _text(info.get("channel") or info.get("uploader"))
    if not isinstance(channel_id, str) or not CHANNEL_ID.match(channel_id) or not name:
        raise SourceError("unexpected channel page from YouTube")
    return {
        "id": channel_id,
        "name": name,
        "artworkUrl": _avatar(info.get("thumbnails")),
        "subscribers": _count(info.get("channel_follower_count")),
        "description": _text(info.get("description")) or None,
    }


def normalize_channel_result(entry: Any) -> dict[str, Any] | None:
    """One channel from YouTube's search page (yt-dlp, flat)."""
    if not isinstance(entry, dict):
        return None
    channel_id = entry.get("channel_id") or entry.get("id")
    name = _text(entry.get("title") or entry.get("channel"))
    if not isinstance(channel_id, str) or not CHANNEL_ID.match(channel_id) or not name:
        return None  # videos or playlists mixed into the results
    return {
        "id": channel_id,
        "name": name,
        "artworkUrl": _avatar(entry.get("thumbnails")),
        "subscribers": _count(entry.get("channel_follower_count")),
        "description": _text(entry.get("description")) or None,
    }


def normalize_upload(entry: Any, artist_refs: list[dict[str, Any]]) -> dict[str, Any] | None:
    """One video of a channel's uploads -> a playable track, with when it was published."""
    if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not _text(entry.get("title")):
        return None
    if entry.get("live_status") in ("is_live", "is_upcoming"):
        return None  # can't be downloaded (yet)
    seconds = entry.get("duration")
    track = _track(
        video_id=entry["id"],
        title=_text(entry["title"]),
        artist_refs=artist_refs,
        album=None,
        seconds=seconds if isinstance(seconds, (int, float)) else None,
        thumbnails=entry.get("thumbnails") or [{"url": f"https://i.ytimg.com/vi/{entry['id']}/hqdefault.jpg", "width": 480}],
    )
    track["sourceUrl"] = f"https://www.youtube.com/watch?v={entry['id']}"
    timestamp = entry.get("timestamp") or entry.get("release_timestamp")
    track["publishedAt"] = int(timestamp) * 1000 if isinstance(timestamp, (int, float)) and timestamp > 0 else None
    return track


def _avatar(thumbnails: Any) -> str | None:
    """The channel picture: square images only (channel tabs also list wide banners)."""
    if not isinstance(thumbnails, list):
        return None
    for t in thumbnails:
        if isinstance(t, dict) and t.get("id") == "avatar_uncropped" and isinstance(t.get("url"), str):
            return _https(t["url"])
    square = [t for t in thumbnails if isinstance(t, dict) and t.get("width") and t.get("height") in (None, t.get("width"))]
    url = largest_thumbnail(square)
    return _https(url) if url else None


def _https(url: str) -> str:
    return f"https:{url}" if url.startswith("//") else url


def _count(value: Any) -> int | None:
    return int(value) if isinstance(value, (int, float)) and value >= 0 else None


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _unique_by_id(channels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    return [c for c in channels if not (c["id"] in seen or seen.add(c["id"]))]


def _error(e: Exception) -> SourceError:
    message = str(e)
    lowered = message.lower()
    if "does not exist" in lowered or "404" in lowered or "this channel" in lowered:
        return NotFound("this channel wasn't found on YouTube")
    if any(w in lowered for w in ("timed out", "connection", "network", "resolve", "unreachable", "ssl")):
        return NetworkError("couldn't reach YouTube")
    return SourceError(message.splitlines()[0][:200] if message else "YouTube couldn't be read")
