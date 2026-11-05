"""Spotify playlists and albums by link, for importing: read from Spotify's public embed page
(the player sites put on their pages), which needs no account. It lists a playlist's first
100 songs with their artists and lengths; longer playlists need an export file (Exportify).
"""

from __future__ import annotations

import json
import re
from typing import Any

import requests

from .errors import InvalidRequest, NetworkError, NotFound, SourceError

EMBED = "https://open.spotify.com/embed/{kind}/{id}"
#: What the embed page lists at most.
EMBED_LIMIT = 100
TIMEOUT = 15
_LINK = re.compile(r"(?:open\.spotify\.com/(?:intl-[a-z-]+/)?(?:embed/)?|spotify:)(playlist|album)[/:]([A-Za-z0-9]{22})")
_ID = re.compile(r"^[A-Za-z0-9]{22}$")
_NEXT_DATA = re.compile(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', re.S)


def parse_link(link: Any) -> tuple[str, str]:
    """("playlist" | "album", id) from a Spotify link, URI or a bare playlist id."""
    text = link.strip() if isinstance(link, str) else ""
    found = _LINK.search(text)
    if found:
        return found.group(1), found.group(2)
    if _ID.match(text):
        return "playlist", text
    raise InvalidRequest("not a Spotify playlist or album link")


def read(link: str, fetch=None) -> dict[str, Any]:
    """A playlist or album: {kind, id, name, owner, tracks: [{id, title, artists, album, durationMs}], truncated}."""
    kind, spotify_id = parse_link(link)
    html = (fetch or _fetch)(EMBED.format(kind=kind, id=spotify_id))
    found = _NEXT_DATA.search(html)
    if not found:
        raise SourceError("unexpected response from Spotify")
    try:
        entity = json.loads(found.group(1))["props"]["pageProps"]["state"]["data"]["entity"]
    except (KeyError, TypeError, ValueError):
        raise NotFound("Spotify didn't find that playlist (is it public?)") from None
    if not isinstance(entity, dict):
        raise NotFound("Spotify didn't find that playlist (is it public?)")
    name = _text(entity.get("name") or entity.get("title"))
    album = name if kind == "album" else None
    tracks = []
    for item in entity.get("trackList") or []:
        if not isinstance(item, dict) or not _text(item.get("title")):
            continue
        uri = _text(item.get("uri"))
        duration = item.get("duration")
        tracks.append({
            "id": uri.rsplit(":", 1)[-1] if uri.startswith("spotify:track:") else None,
            "title": _text(item["title"]),
            "artists": split_artists(item.get("subtitle")),
            "album": album,
            "durationMs": int(duration) if isinstance(duration, (int, float)) and duration > 0 else None,
        })
    return {
        "kind": kind, "id": spotify_id, "name": name or "Spotify playlist",
        "owner": _text(entity.get("subtitle")) or None, "tracks": tracks,
        # The page lists the first 100; exactly 100 means there may be more.
        "truncated": kind == "playlist" and len(tracks) >= EMBED_LIMIT,
    }


def split_artists(subtitle: Any) -> list[str]:
    """ "Mike Posner, Gigamesh" -> ["Mike Posner", "Gigamesh"]."""
    return [a.strip() for a in _text(subtitle).replace(" ", " ").split(",") if a.strip()]


def _fetch(url: str) -> str:
    try:
        response = requests.get(url, headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "en"}, timeout=TIMEOUT)
    except (requests.ConnectionError, requests.Timeout) as e:
        raise NetworkError("could not reach Spotify") from e
    if response.status_code == 404:
        raise NotFound("Spotify didn't find that playlist (is it public?)")
    if response.status_code != 200:
        raise SourceError(f"Spotify answered {response.status_code}")
    return response.text


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""
