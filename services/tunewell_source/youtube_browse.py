"""Browsing YouTube Music without a search: genres and moods with their playlists,
the charts, and podcasts (popular shows, or shows on a topic).

Reads YouTube Music's own pages; ytmusicapi's parsers for them fail on items that
aren't playlists (a genre page also lists songs, videos and albums), so they are read
here, keeping only what the app can open.
"""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any

from .errors import InvalidRequest, SourceError
from .youtube import _call, _text, largest_thumbnail

GENRES_PAGE = "FEmusic_moods_and_genres"
GENRE_PAGE = "FEmusic_moods_and_genres_category"
PODCASTS_PAGE = "FEmusic_non_music_audio"
#: Shows listed for a topic.
PODCAST_LIMIT = 20
#: Well-known shows are looked up for this long at most.
NAMED_SHOWS_SECONDS = 12
#: Episodes listed on a show's page.
EPISODE_LIMIT = 100


#: Artists looked up at once by name.
ARTIST_LIMIT = 40


class Browse:
    def __init__(self, client_of, find_artist=None) -> None:
        #: () -> the ytmusicapi client (made when first needed, shared with search).
        self._client_of = client_of
        #: name -> {id, name, artworkUrl} (the source's artist lookup).
        self._find_artist = find_artist

    def _browse(self, browse_id: str, params: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"browseId": browse_id}
        if params:
            body["params"] = params
        page = _call(lambda: self._client_of()._send_request("browse", body))
        if not isinstance(page, dict):
            raise SourceError("unexpected response from YouTube Music")
        return page

    def genres(self) -> dict[str, Any]:
        """Moods and genres, by group: [{title, items: [{id, title, color}]}]."""
        groups = []
        for section in _sections(self._browse(GENRES_PAGE)):
            grid = section.get("gridRenderer")
            if not isinstance(grid, dict):
                continue
            title = _runs_text(_dig(grid, "header", "gridHeaderRenderer", "title"))
            items = [g for g in (_genre(i.get("musicNavigationButtonRenderer")) for i in grid.get("items") or [] if isinstance(i, dict)) if g]
            if items:
                groups.append({"title": title, "items": items})
        if not groups:
            raise SourceError("unexpected response from YouTube Music")
        return {"groups": groups}

    def genre(self, genre_id: str) -> dict[str, Any]:
        """A genre or mood's page: its playlists and albums, by shelf."""
        if not isinstance(genre_id, str) or not genre_id.strip():
            raise InvalidRequest("no genre given")
        page = self._browse(GENRE_PAGE, genre_id.strip())
        shelves = []
        for section in _sections(page):
            shelf = section.get("musicCarouselShelfRenderer")
            if not isinstance(shelf, dict):
                continue
            title = _runs_text(_dig(shelf, "header", "musicCarouselShelfBasicHeaderRenderer", "title"))
            playlists, albums = [], []
            for item in shelf.get("contents") or []:
                two_row = item.get("musicTwoRowItemRenderer") if isinstance(item, dict) else None
                if not isinstance(two_row, dict):
                    continue  # songs and the like: not something to open
                browse_id = _browse_id(two_row)
                if browse_id.startswith("VL"):
                    playlists.append(_playlist(two_row, browse_id[2:]))
                elif browse_id.startswith("MPREb"):
                    albums.append(_album(two_row, browse_id))
            if playlists or albums:
                shelves.append({"title": title, "playlists": playlists, "albums": albums})
        return {"title": _runs_text(_dig(page, "header", "musicHeaderRenderer", "title")) or None, "shelves": shelves}

    def charts(self, country: str | None = None) -> dict[str, Any]:
        """What's popular in a country ("ZZ" or none: the world): chart playlists and top artists."""
        code = (country or "ZZ").strip().upper()
        if len(code) != 2 or not code.isalpha():
            raise InvalidRequest("not a country code")
        raw = _call(lambda: self._client_of().get_charts(code))
        if not isinstance(raw, dict):
            raise SourceError("unexpected response from YouTube Music")
        playlists = []
        for key in ("videos", "daily", "weekly", "genres"):
            for p in raw.get(key) or []:
                if isinstance(p, dict) and isinstance(p.get("playlistId"), str):
                    playlists.append({"id": p["playlistId"].removeprefix("VL"), "title": _text(p.get("title")), "author": None,
                                      "trackCount": None, "artworkUrl": largest_thumbnail(p.get("thumbnails"))})
        playlists.sort(key=_chart_order)
        artists = []
        for a in raw.get("artists") or []:
            if isinstance(a, dict) and isinstance(a.get("browseId"), str) and _text(a.get("title")):
                rank = a.get("rank")
                artists.append({"id": a["browseId"], "name": _text(a["title"]), "artworkUrl": largest_thumbnail(a.get("thumbnails")),
                                "rank": int(rank) if isinstance(rank, str) and rank.isdigit() else None,
                                "trend": a.get("trend") if a.get("trend") in ("up", "down", "neutral") else None})
        options = (raw.get("countries") or {}).get("options") or []
        return {"country": code, "countries": [c for c in options if isinstance(c, str)], "playlists": playlists, "artists": artists}

    def _find_shows(self, query: str, limit: int) -> list[dict[str, Any]]:
        raw = _call(lambda: self._client_of().search(query, filter="podcasts", limit=limit))
        shows = []
        for r in raw or []:
            if isinstance(r, dict) and str(r.get("browseId") or "").startswith("MPSP") and _text(r.get("title")):
                shows.append({"id": r["browseId"], "title": _text(r["title"]), "author": _text(r.get("author")) or None,
                              "trackCount": None, "artworkUrl": largest_thumbnail(r.get("thumbnails"))})
        return shows

    def _named_show(self, name: str) -> dict[str, Any] | None:
        """The show called `name`, if YouTube Music has it (best effort: None on any failure)."""
        try:
            found = self._find_shows(name, 3)
        except Exception:
            return None
        want = _plain(name)
        return next((s for s in found if want in _plain(s["title"]) or _plain(s["title"]) in want), None)

    def podcasts(self, topic: str | None = None, names: list[str] | None = None) -> dict[str, Any]:
        """Podcast shows: YouTube Music's popular ones, or (with `topic`) shows for it: the
        well-known `names` first (search ranks by how well a name matches, not by how popular
        a show is), then others found for the topic."""
        if topic and topic.strip():
            wanted = [n for n in (names or []) if isinstance(n, str) and n.strip()][:PODCAST_LIMIT]
            pool = ThreadPoolExecutor(max_workers=6)
            try:
                lookups = [pool.submit(self._named_show, n) for n in wanted]
                found = self._find_shows(topic.strip(), PODCAST_LIMIT)
                # On a slow connection, the shows that have answered by then (the rest are left out).
                wait(lookups, timeout=NAMED_SHOWS_SECONDS)
                named = [f.result() for f in lookups if f.done()]
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
            listed = [s for s in named if s] + found
            shows, seen = [], set()
            for s in listed:
                if s["id"] not in seen:
                    seen.add(s["id"])
                    shows.append(s)
            return {"shows": shows[:PODCAST_LIMIT]}
        shows = []
        for section in _sections(self._browse(PODCASTS_PAGE)):
            shelf = section.get("musicCarouselShelfRenderer")
            if not isinstance(shelf, dict):
                continue
            for item in shelf.get("contents") or []:
                two_row = item.get("musicTwoRowItemRenderer") if isinstance(item, dict) else None
                if isinstance(two_row, dict) and _browse_id(two_row).startswith("MPSP"):
                    shows.append(_playlist(two_row, _browse_id(two_row)))
            if shows:
                break  # the first shelf of shows: "Popular shows"
        return {"shows": shows}

    def artists(self, names: list[str] | None = None) -> dict[str, Any]:
        """Artists by name, in that order, with their pictures; names not found are left out."""
        wanted = [n.strip() for n in (names or []) if isinstance(n, str) and n.strip()][:ARTIST_LIMIT]
        if self._find_artist is None or not wanted:
            return {"artists": []}

        def find(name):
            try:
                return self._find_artist(name)
            except Exception:  # not found, or a failed request: just not listed
                return None

        with ThreadPoolExecutor(max_workers=6) as pool:
            found = [a for a in pool.map(find, wanted) if a]
        unique, seen = [], set()
        for a in found:
            if a["id"] not in seen:
                seen.add(a["id"])
                unique.append(a)
        return {"artists": unique}

    def podcast(self, show_id: str) -> dict[str, Any]:
        """A podcast show with its episodes, in the shape of a playlist preview."""
        if not isinstance(show_id, str) or not show_id.startswith("MPSP"):
            raise InvalidRequest("not a podcast show")
        raw = _call(lambda: self._client_of().get_podcast(show_id))
        if not isinstance(raw, dict) or not _text(raw.get("title")):
            raise SourceError("unexpected response from YouTube Music")
        author = raw.get("author")
        author_name = _text(author.get("name")) if isinstance(author, dict) else _text(author)
        author_ref = [{"name": author_name, "id": author.get("id") if isinstance(author, dict) else None}] if author_name else []
        episodes = []
        for e in (raw.get("episodes") or [])[:EPISODE_LIMIT]:
            if not isinstance(e, dict) or not isinstance(e.get("videoId"), str) or not _text(e.get("title")):
                continue
            seconds = e.get("duration_seconds") or _episode_seconds(e.get("duration"))
            art = largest_thumbnail(e.get("thumbnails"))
            episodes.append({
                "source": "youtube", "sourceId": e["videoId"], "title": _text(e["title"]), "artist": author_name or None,
                "album": _text(raw["title"]), "durationMs": int(seconds * 1000) if isinstance(seconds, (int, float)) else None,
                "artworkUrl": art, "thumbnailUrl": art, "artistRefs": author_ref,
                "sourceUrl": f"https://music.youtube.com/watch?v={e['videoId']}",
            })
        return {
            "id": show_id, "title": _text(raw["title"]), "author": author_name or None,
            "description": _text(raw.get("description")) or None, "artworkUrl": largest_thumbnail(raw.get("thumbnails")),
            "trackCount": None, "tracks": episodes, "truncated": False,
        }


def _chart_order(playlist: dict[str, Any]) -> int:
    """The main charts first: top songs, then today's, what's trending, genres, live performances."""
    title = playlist["title"].lower()
    for i, words in enumerate(("top 100 music videos", "daily top", "trending")):
        if words in title:
            return i
    return 4 if "live" in title else 3


def _plain(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", text.lower())


def _dig(value: Any, *keys: Any) -> Any:
    for k in keys:
        if isinstance(value, dict):
            value = value.get(k)
        elif isinstance(value, list) and isinstance(k, int) and -len(value) <= k < len(value):
            value = value[k]
        else:
            return None
    return value


def _sections(page: dict[str, Any]) -> list[dict[str, Any]]:
    tabs = _dig(page, "contents", "singleColumnBrowseResultsRenderer", "tabs") or []
    sections = _dig(tabs, 0, "tabRenderer", "content", "sectionListRenderer", "contents") or []
    return [s for s in sections if isinstance(s, dict)]


def _runs_text(value: Any) -> str:
    runs = value.get("runs") if isinstance(value, dict) else None
    return "".join(_text(r.get("text")) for r in runs if isinstance(r, dict)).strip() if isinstance(runs, list) else ""


def _browse_id(two_row: dict[str, Any]) -> str:
    found = _dig(two_row, "navigationEndpoint", "browseEndpoint", "browseId") or _dig(two_row, "title", "runs", 0, "navigationEndpoint", "browseEndpoint", "browseId")
    return found if isinstance(found, str) else ""


def _art(two_row: dict[str, Any]) -> str | None:
    return largest_thumbnail(_dig(two_row, "thumbnailRenderer", "musicThumbnailRenderer", "thumbnail", "thumbnails"))


def _genre(button: Any) -> dict[str, Any] | None:
    if not isinstance(button, dict):
        return None
    params = _dig(button, "clickCommand", "browseEndpoint", "params")
    title = _runs_text(button.get("buttonText"))
    if not isinstance(params, str) or not title:
        return None
    argb = _dig(button, "solid", "leftStripeColor")
    color = f"#{argb & 0xFFFFFF:06x}" if isinstance(argb, int) else None
    return {"id": params, "title": title, "color": color}


def _playlist(two_row: dict[str, Any], playlist_id: str) -> dict[str, Any]:
    runs = _dig(two_row, "subtitle", "runs") or []
    # "Playlist • Someone" (community) or a list of artists (YouTube Music's own): the part after the dot, else it all.
    texts = [r.get("text") for r in runs if isinstance(r, dict) and isinstance(r.get("text"), str)]
    if " • " in texts:
        texts = texts[texts.index(" • ") + 1:]
    author = "".join(texts).strip() or None
    return {"id": playlist_id, "title": _runs_text(two_row.get("title")), "author": author, "trackCount": None, "artworkUrl": _art(two_row)}


def _episode_seconds(text: Any) -> int | None:
    """ "1 hr 5 min", "30 min", "45 sec" -> seconds."""
    if not isinstance(text, str):
        return None
    units = {"hr": 3600, "hrs": 3600, "min": 60, "mins": 60, "sec": 1, "secs": 1}
    words = text.split()
    total, found = 0, False
    for number, unit in zip(words, words[1:]):
        if number.isdigit() and unit in units:
            total += int(number) * units[unit]
            found = True
    return total if found else None


def _album(two_row: dict[str, Any], album_id: str) -> dict[str, Any]:
    refs, kind, year = [], None, None
    for r in _dig(two_row, "subtitle", "runs") or []:
        if not isinstance(r, dict):
            continue
        text = _text(r.get("text")).strip()
        artist_id = _dig(r, "navigationEndpoint", "browseEndpoint", "browseId")
        if isinstance(artist_id, str) and artist_id.startswith("UC"):
            refs.append({"name": text, "id": artist_id})
        elif text.isdigit() and len(text) == 4:
            year = text
        elif text in ("Album", "Single", "EP"):
            kind = text
    return {"id": album_id, "title": _runs_text(two_row.get("title")), "kind": kind, "year": year, "artworkUrl": _art(two_row), "artistRefs": refs}
