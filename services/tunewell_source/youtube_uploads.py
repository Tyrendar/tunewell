"""A channel's uploads page by page, newest, oldest or most popular first: what YouTube's own
Videos tab shows (its "Latest / Popular / Oldest" chips and "load more"), read from the page
and YouTube's web API. yt-dlp can't sort a channel's uploads, so this reads them itself.

    first(channel_id, sort) -> {summary, uploads: [entry], more: token | None}
    next(token)             -> {uploads: [entry], more: token | None}

Entries are shaped like yt-dlp's flat ones ({id, title, duration, timestamp}) so the channel
code turns both into tracks the same way. `more` continues the same list.
"""

from __future__ import annotations

import json
import re
import time
from typing import Any, Callable

from .errors import NetworkError, NotFound, SourceError

TIMEOUT_SECONDS = 15
SORTS = ("newest", "oldest", "popular")
# The chip YouTube shows for each order (English: the page is asked for in English).
_CHIPS = {"newest": "Latest", "oldest": "Oldest", "popular": "Popular"}
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}
# Past the cookie-consent page (EU), in English.
_COOKIES = {"SOCS": "CAI", "PREF": "hl=en&gl=US"}
_INITIAL_DATA = re.compile(r"var ytInitialData\s*=\s*(\{.*?\});\s*</script>", re.S)
_CLIENT_VERSION = re.compile(r'"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"')
_FALLBACK_VERSION = "2.20260101.00.00"
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
TOKEN = re.compile(r"^[A-Za-z0-9_%=-]{10,8000}$")
_AGO = re.compile(r"(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago", re.I)
_SECONDS = {"second": 1, "minute": 60, "hour": 3600, "day": 86400, "week": 7 * 86400, "month": 30 * 86400, "year": 365 * 86400}
_SUBSCRIBERS = re.compile(r"^([\d.,]+)\s*([KMB]?)\s+subscribers?$", re.I)

PageGetter = Callable[[str], str]
Poster = Callable[[str, dict[str, Any]], dict[str, Any]]


def _session() -> Any:
    import requests

    s = requests.Session()
    s.headers.update(_HEADERS)
    s.cookies.update(_COOKIES)
    return s


def get_page(url: str) -> str:
    try:
        response = _session().get(url, timeout=TIMEOUT_SECONDS)
    except Exception as e:
        raise NetworkError("couldn't reach YouTube") from e
    if response.status_code == 404:
        raise NotFound("this channel wasn't found on YouTube")
    if response.status_code != 200:
        raise SourceError(f"YouTube answered {response.status_code}")
    return response.text


def post_browse(url: str, body: dict[str, Any]) -> dict[str, Any]:
    try:
        response = _session().post(url, json=body, timeout=TIMEOUT_SECONDS)
    except Exception as e:
        raise NetworkError("couldn't reach YouTube") from e
    if response.status_code != 200:
        raise SourceError(f"YouTube answered {response.status_code}")
    try:
        return response.json()
    except ValueError as e:
        raise SourceError("YouTube's answer wasn't readable") from e


class Uploads:
    def __init__(self, get: PageGetter = get_page, post: Poster = post_browse, now: Callable[[], float] = time.time) -> None:
        # All injectable: tests run without the network.
        self._get = get
        self._post = post
        self._now = now
        self._version = _FALLBACK_VERSION

    def first(self, channel_id: str, sort: str) -> dict[str, Any]:
        html = self._get(f"https://www.youtube.com/channel/{channel_id}/videos")
        found = _CLIENT_VERSION.search(html)
        if found:
            self._version = found.group(1)
        match = _INITIAL_DATA.search(html)
        if not match:
            raise SourceError("unexpected channel page from YouTube")
        try:
            data = json.loads(match.group(1))
        except ValueError as e:
            raise SourceError("unexpected channel page from YouTube") from e
        summary = summary_of(data)
        grid = _videos_grid(data)
        if grid is None:
            # A channel without a Videos tab (only shorts, or only podcasts): nothing to list.
            return {"summary": summary, "uploads": [], "more": None}
        if sort == "newest":
            uploads, more = self._items(grid.get("contents"))
        else:
            token = _chip_token(grid, _CHIPS[sort])
            if not token:
                raise SourceError(f"YouTube doesn't offer this channel's uploads {sort} first")
            uploads, more = self._continue(token)
        return {"summary": summary, "uploads": uploads, "more": more}

    def next(self, token: str) -> dict[str, Any]:
        uploads, more = self._continue(token)
        return {"uploads": uploads, "more": more}

    def _continue(self, token: str) -> tuple[list[dict[str, Any]], str | None]:
        body = {"context": {"client": {"clientName": "WEB", "clientVersion": self._version, "hl": "en", "gl": "US"}}, "continuation": token}
        answer = self._post("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", body)
        items: list[Any] = []
        for action in answer.get("onResponseReceivedActions") or []:
            if not isinstance(action, dict):
                continue
            for key in ("reloadContinuationItemsCommand", "appendContinuationItemsAction"):
                found = action.get(key)
                # A sorted list comes back as the chip bar (the header) and the videos (the body).
                if isinstance(found, dict) and found.get("slot") != "RELOAD_CONTINUATION_SLOT_HEADER":
                    items.extend(found.get("continuationItems") or [])
        return self._items(items)

    def _items(self, items: Any) -> tuple[list[dict[str, Any]], str | None]:
        uploads, more = [], None
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict):
                continue
            if "continuationItemRenderer" in item:
                more = _dig(item, "continuationItemRenderer", "continuationEndpoint", "continuationCommand", "token")
                continue
            entry = entry_of(_dig(item, "richItemRenderer", "content") or item, self._now())
            if entry:
                uploads.append(entry)
        return uploads, more if isinstance(more, str) else None


def summary_of(data: dict[str, Any]) -> dict[str, Any]:
    meta = _dig(data, "metadata", "channelMetadataRenderer") or {}
    channel_id = meta.get("externalId")
    name = meta.get("title")
    if not isinstance(channel_id, str) or not isinstance(name, str) or not name.strip():
        raise SourceError("unexpected channel page from YouTube")
    pictures = _dig(meta, "avatar", "thumbnails") or []
    best = max((p for p in pictures if isinstance(p, dict) and isinstance(p.get("url"), str)), key=lambda p: p.get("width") or 0, default=None)
    description = meta.get("description")
    return {
        "id": channel_id,
        "name": name.strip(),
        "artworkUrl": best["url"] if best else None,
        "subscribers": _subscribers(data.get("header")),
        "description": (description.strip() or None) if isinstance(description, str) else None,
    }


def entry_of(content: dict[str, Any], now: float) -> dict[str, Any] | None:
    """One video in the grid (YouTube's newer lockup or older video renderer), yt-dlp style."""
    lockup = content.get("lockupViewModel")
    if isinstance(lockup, dict):
        if lockup.get("contentType") not in (None, "LOCKUP_CONTENT_TYPE_VIDEO"):
            return None
        video_id = lockup.get("contentId")
        title = _dig(lockup, "metadata", "lockupMetadataViewModel", "title", "content")
        badges = [
            _dig(b, "thumbnailBadgeViewModel", "text")
            for o in _dig(lockup, "contentImage", "thumbnailViewModel", "overlays") or []
            for b in (_dig(o, "thumbnailBottomOverlayViewModel", "badges") or [])
        ]
        texts = []
        for row in _dig(lockup, "metadata", "lockupMetadataViewModel", "metadata", "contentMetadataViewModel", "metadataRows") or []:
            for part in (row or {}).get("metadataParts") or []:
                texts += [part.get("accessibilityLabel"), _dig(part, "text", "content")]
    else:
        video = content.get("videoRenderer")
        if not isinstance(video, dict):
            return None
        video_id = video.get("videoId")
        title = _dig(video, "title", "runs", 0, "text") or _dig(video, "title", "simpleText")
        badges = [_dig(video, "lengthText", "simpleText")]
        texts = [_dig(video, "publishedTimeText", "simpleText")]
    if not isinstance(video_id, str) or not _VIDEO_ID.match(video_id) or not isinstance(title, str) or not title.strip():
        return None
    badges = [b for b in badges if isinstance(b, str)]
    if any(b.strip().upper() in ("LIVE", "UPCOMING", "PREMIERE") for b in badges):
        return None  # can't be downloaded (yet)
    duration = next((d for d in map(_duration, badges) if d is not None), None)
    ago = next((a for a in map(_ago, [t for t in texts if isinstance(t, str)]) if a is not None), None)
    return {
        "id": video_id,
        "title": title.strip(),
        "duration": duration,
        "timestamp": int(now - ago) if ago is not None else None,
        "thumbnails": [{"url": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg", "width": 480, "height": 360}],
    }


def _videos_grid(data: dict[str, Any]) -> dict[str, Any] | None:
    for tab in _dig(data, "contents", "twoColumnBrowseResultsRenderer", "tabs") or []:
        renderer = (tab or {}).get("tabRenderer") or {}
        grid = _dig(renderer, "content", "richGridRenderer")
        if renderer.get("selected") and isinstance(grid, dict):
            return grid
    return None


def _chip_token(grid: dict[str, Any], text: str) -> str | None:
    chips = _dig(grid, "header", "chipBarViewModel", "chips") or _dig(grid, "header", "feedFilterChipBarRenderer", "contents") or []
    for chip in chips:
        model = (chip or {}).get("chipViewModel") or (chip or {}).get("chipCloudChipRenderer") or {}
        label = model.get("text") if isinstance(model.get("text"), str) else _dig(model, "text", "simpleText")
        if isinstance(label, str) and label.strip().lower() == text.lower():
            command = _dig(model, "tapCommand", "innertubeCommand") or model.get("navigationEndpoint") or {}
            token = _dig(command, "continuationCommand", "token")
            return token if isinstance(token, str) else None
    return None


def _subscribers(header: Any) -> int | None:
    for text in _strings(header):
        match = _SUBSCRIBERS.match(text.strip())
        if match:
            number = float(match.group(1).replace(",", ""))
            return int(round(number * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9}[match.group(2).upper()]))
    return None


def _duration(text: str) -> int | None:
    parts = text.strip().split(":")
    if not 2 <= len(parts) <= 3 or not all(p.isdigit() for p in parts):
        return None
    seconds = 0
    for p in parts:
        seconds = seconds * 60 + int(p)
    return seconds


def _ago(text: str) -> int | None:
    """Seconds ago for "3 weeks ago" / "Streamed 2 days ago"."""
    match = _AGO.search(text)
    return int(match.group(1)) * _SECONDS[match.group(2).lower()] if match else None


def _strings(value: Any) -> Any:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)


def _dig(value: Any, *path: Any) -> Any:
    for key in path:
        if isinstance(key, int):
            value = value[key] if isinstance(value, list) and len(value) > key else None
        else:
            value = value.get(key) if isinstance(value, dict) else None
        if value is None:
            return None
    return value
