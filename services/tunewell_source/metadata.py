"""Music metadata from MusicBrainz, Last.fm and ListenBrainz: an artist's genres and tags,
similar artists (Last.fm's, and ListenBrainz's from what people play in the same sessions),
a song's release year and tags, and songs similar to a song (Last.fm). Lookup only: what the tags mean (genre, scene, mood),
how they're normalized and how they shape recommendations is decided in the app.

Polite by design: MusicBrainz asks for at most one request a second and a User-Agent that
says who's asking; Last.fm needs the person's own API key (passed per request, never kept).
Each provider's outcome is reported separately ("ok", "not_found", "rate_limited",
"error", "skipped"), so one being down still leaves the other's answer.
"""

from __future__ import annotations

import re
import threading
import time
import unicodedata
from typing import Any, Callable

from .errors import InvalidRequest, NetworkError

MUSICBRAINZ = "https://musicbrainz.org/ws/2"
LASTFM = "https://ws.audioscrobbler.com/2.0/"
LISTENBRAINZ_SIMILAR = "https://labs.api.listenbrainz.org/similar-artists/json"
# ListenBrainz's similar artists: from listening sessions over ~20 years, at least 10 sessions in common.
LISTENBRAINZ_ALGORITHM = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30"
LISTENBRAINZ_LIMIT = 30
USER_AGENT = "Tunewell/1.0 ( https://github.com/Tyrendar/tunewell )"
TIMEOUT_SECONDS = 10
MB_INTERVAL_SECONDS = 1.1  # MusicBrainz: at most one request a second
MB_BUSY_PAUSE_SECONDS = 3  # after "too many requests", before the one retry
MB_MIN_SCORE = 90  # search matches below this are someone else
SIMILAR_LIMIT = 30
MAX_TITLES = 5  # songs checked when telling apart artists of the same name
MAX_CANDIDATES = 5
_KEY = re.compile(r"^[0-9a-f]{32}$")

Getter = Callable[..., Any]


def _get(url: str, **kwargs: Any) -> Any:
    import requests

    return requests.get(url, timeout=TIMEOUT_SECONDS, **kwargs)


class _RateLimited(Exception):
    pass


class _NotFound(Exception):
    pass


def name_key(name: str) -> str:
    """Names compared loosely: case, accents, punctuation and spacing don't matter."""
    text = unicodedata.normalize("NFKD", name.casefold())
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"[^\w]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


# YouTube titles carry extras that aren't part of the song's name.
_TITLE_EXTRAS = re.compile(
    r"\s*[\(\[][^\)\]]*(official|video|audio|lyric|lyrics|visuali[sz]er|music video|mv|hd|4k|remaster(ed)?)[^\)\]]*[\)\]]",
    re.IGNORECASE,
)
_FEATURING = re.compile(r"\s*[\(\[]?\s*(feat\.?|ft\.?|featuring)\s.*$", re.IGNORECASE)


def clean_title(title: str) -> str:
    """"Song (Official Video) [feat. X]" → "Song"."""
    cleaned = _FEATURING.sub("", _TITLE_EXTRAS.sub("", title)).strip(" -–—|")
    return cleaned or title.strip()


def _lucene(text: str) -> str:
    """Quoted for a MusicBrainz search (its query syntax treats these characters specially)."""
    return '"' + re.sub(r'([\\"])', r"\\\1", text) + '"'


class Metadata:
    def __init__(self, get: Getter = _get, clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep) -> None:
        self._get, self._clock, self._sleep = get, clock, sleep
        self._mb_lock = threading.Lock()
        self._mb_next = 0.0

    # ---- requests -------------------------------------------------------

    def _mb(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        with self._mb_lock:  # one request at a time, a second apart (across threads)
            for attempt in range(2):
                wait = self._mb_next - self._clock()
                if wait > 0:
                    self._sleep(wait)
                self._mb_next = self._clock() + MB_INTERVAL_SECONDS
                try:
                    response = self._get(f"{MUSICBRAINZ}/{path}", params={**params, "fmt": "json"}, headers={"User-Agent": USER_AGENT})
                except Exception as e:
                    raise NetworkError("couldn't reach MusicBrainz") from e
                if response.status_code not in (429, 503):
                    break
                # Busy (often others on the same network): one more try after a pause.
                self._mb_next = self._clock() + MB_BUSY_PAUSE_SECONDS
        if response.status_code in (429, 503):
            raise _RateLimited()
        if response.status_code == 404:
            raise _NotFound()
        if response.status_code != 200:
            raise NetworkError(f"MusicBrainz answered {response.status_code}")
        try:
            return response.json()
        except ValueError as e:
            raise NetworkError("MusicBrainz sent something unreadable") from e

    def _lastfm(self, method: str, key: str, params: dict[str, Any]) -> dict[str, Any]:
        try:
            response = self._get(
                LASTFM,
                params={**params, "method": method, "api_key": key, "format": "json", "autocorrect": 1},
                headers={"User-Agent": USER_AGENT},
            )
        except Exception as e:
            raise NetworkError("couldn't reach Last.fm") from e
        try:
            data = response.json()
        except ValueError as e:
            raise NetworkError(f"Last.fm answered {response.status_code}") from e
        error = data.get("error") if isinstance(data, dict) else None
        if error == 29 or response.status_code == 429:
            raise _RateLimited()
        if error == 6:
            raise _NotFound()
        if error in (10, 26):
            raise InvalidRequest("Last.fm didn't accept the API key")
        if error or response.status_code != 200:
            raise NetworkError(f"Last.fm: {data.get('message') if isinstance(data, dict) else response.status_code}")
        return data

    @staticmethod
    def _attempt(outcome: dict[str, str], provider: str, work: Callable[[], Any]) -> Any:
        """Runs one provider's part, recording how it went; None when it gave nothing."""
        try:
            result = work()
            outcome.setdefault(provider, "ok")
            return result
        except _NotFound:
            outcome[provider] = "not_found"
        except _RateLimited:
            outcome[provider] = "rate_limited"
        except InvalidRequest:
            outcome[provider] = "bad_key"
        except NetworkError:
            outcome[provider] = "error"
        return None

    @staticmethod
    def _check(outcome: dict[str, str]) -> None:
        """Nothing answered at all: an error the app backs off from (rather than "no data")."""
        answered = any(v in ("ok", "not_found") for v in outcome.values())
        if not answered and "error" in outcome.values():
            raise NetworkError("couldn't reach MusicBrainz or Last.fm")

    # ---- artists --------------------------------------------------------

    def artist(self, name: str, lastfm_key: str | None = None, titles: list[str] | None = None) -> dict[str, Any]:
        """{name, mbid, country, tags: [{name, count, source}], similar: [{name, match}], sources}.

        `titles`: a few of the artist's songs you have. Many artists share a name; with
        titles, MusicBrainz's artist is only taken if it has one of them.
        """
        name = _require_text(name, "name")
        songs = [clean_title(t) for t in (titles or []) if isinstance(t, str) and t.strip()][:MAX_TITLES]
        key = _optional_key(lastfm_key)
        outcome: dict[str, str] = {}
        result: dict[str, Any] = {"name": name, "mbid": None, "country": None, "tags": [], "similar": [], "sources": outcome}

        found = self._attempt(outcome, "musicbrainz", lambda: self._mb_artist(name, songs))
        if found:
            result.update(mbid=found["mbid"], country=found["country"])
            result["tags"] += found["tags"]
        if result["mbid"]:
            mbid = result["mbid"]
            found_lb = self._attempt(outcome, "listenbrainz", lambda: self._lb_similar(mbid))
            result["similar"] = _merge_similar(result["similar"], found_lb or [])
        if key:
            def lastfm() -> None:
                query = {"mbid": result["mbid"]} if result["mbid"] else {"artist": name}
                tags = self._lastfm("artist.gettoptags", key, query)
                result["tags"] += _lastfm_tags(tags.get("toptags"))
                similar = self._lastfm("artist.getsimilar", key, {**query, "limit": SIMILAR_LIMIT})
                result["similar"] = _merge_similar(_lastfm_similar(similar.get("similarartists")), result["similar"])

            self._attempt(outcome, "lastfm", lastfm)
        else:
            outcome["lastfm"] = "skipped"
        self._check(outcome)
        return result

    def _lb_similar(self, mbid: str) -> list[dict[str, Any]]:
        """ListenBrainz: artists people play in the same listening sessions, most first (0..1)."""
        try:
            response = self._get(
                LISTENBRAINZ_SIMILAR,
                params={"artist_mbids": mbid, "algorithm": LISTENBRAINZ_ALGORITHM},
                headers={"User-Agent": USER_AGENT},
            )
        except Exception as e:
            raise NetworkError("couldn't reach ListenBrainz") from e
        if response.status_code == 429:
            raise _RateLimited()
        if response.status_code != 200:
            raise NetworkError(f"ListenBrainz answered {response.status_code}")
        try:
            rows = response.json()
        except ValueError as e:
            raise NetworkError("ListenBrainz sent something unreadable") from e
        rows = [r for r in rows if isinstance(r, dict) and r.get("name") and r.get("artist_mbid") != mbid][:LISTENBRAINZ_LIMIT]
        top = max([float(r.get("score") or 0) for r in rows] + [1.0])
        return [{"name": r["name"], "match": round(float(r.get("score") or 0) / top, 3)} for r in rows]

    # ---- similar songs ---------------------------------------------------

    def similar_tracks(self, artist: str, title: str, lastfm_key: str | None = None) -> dict[str, Any]:
        """Songs listeners of this one also play (Last.fm; needs the key): {tracks: [{artist, title, match}], sources}."""
        artist = _require_text(artist, "artist")
        title = clean_title(_require_text(title, "title"))
        key = _optional_key(lastfm_key)
        outcome: dict[str, str] = {}
        result: dict[str, Any] = {"tracks": [], "sources": outcome}
        if not key:
            outcome["lastfm"] = "skipped"
            return result

        def lastfm() -> None:
            data = self._lastfm("track.getsimilar", key, {"artist": artist, "track": title, "limit": SIMILAR_LIMIT})
            block = (data.get("similartracks") or {}).get("track") if isinstance(data, dict) else None
            if isinstance(block, dict):
                block = [block]
            for t in block or []:
                if not isinstance(t, dict) or not t.get("name"):
                    continue
                who = t.get("artist") if isinstance(t.get("artist"), dict) else {}
                if not who.get("name"):
                    continue
                try:
                    match = max(0.0, min(1.0, float(t.get("match") or 0)))
                except (TypeError, ValueError):
                    match = 0.0
                result["tracks"].append({"artist": who["name"], "title": t["name"], "match": match})

        self._attempt(outcome, "lastfm", lastfm)
        self._check(outcome)
        return result

    def _mb_artist(self, name: str, songs: list[str]) -> dict[str, Any]:
        search = self._mb("artist", {"query": f"artist:{_lucene(name)}", "limit": 10})
        wanted = name_key(name)
        candidates = [
            a for a in search.get("artists") or []
            if (a.get("score") or 0) >= MB_MIN_SCORE
            and any(name_key(n) == wanted for n in [a.get("name") or "", a.get("sort-name") or ""] + [x.get("name") or "" for x in a.get("aliases") or []] if n)
        ]
        # With songs to go by, the artist must have one of them (someone else of the same name won't).
        if songs and candidates:
            having = self._with_songs([a["id"] for a in candidates[:MAX_CANDIDATES]], songs)
            candidates = [a for a in candidates if a["id"] in having]
        match = candidates[0] if candidates else None
        if match is None:
            raise _NotFound()
        detail = self._mb(f"artist/{match['id']}", {"inc": "genres+tags"})
        tags = [{"name": g["name"], "count": g.get("count") or 0, "source": "musicbrainz", "genre": True} for g in detail.get("genres") or [] if g.get("name")]
        genre_names = {t["name"] for t in tags}
        tags += [
            {"name": t["name"], "count": t.get("count") or 0, "source": "musicbrainz", "genre": False}
            for t in detail.get("tags") or []
            if t.get("name") and t["name"] not in genre_names
        ]
        return {"mbid": match["id"], "country": detail.get("country") or match.get("country"), "tags": tags}

    def _with_songs(self, mbids: list[str], songs: list[str]) -> set[str]:
        """Which of these artists have one of the songs (one request for all of them)."""
        artists = " OR ".join(f"arid:{m}" for m in mbids)
        titles = " OR ".join(f"recording:{_lucene(t)}" for t in songs)
        found = self._mb("recording", {"query": f"({artists}) AND ({titles})", "limit": 25})
        wanted = {name_key(t) for t in songs}
        return {
            (c.get("artist") or {}).get("id")
            for r in found.get("recordings") or []
            if name_key(r.get("title") or "") in wanted
            for c in r.get("artist-credit") or []
            if isinstance(c, dict)
        } & set(mbids)

    # ---- songs ----------------------------------------------------------

    def track(self, artist: str, title: str, lastfm_key: str | None = None) -> dict[str, Any]:
        """{mbid, releaseYear, album, tags: [{name, count, source}], sources}."""
        artist = _require_text(artist, "artist")
        title = clean_title(_require_text(title, "title"))
        key = _optional_key(lastfm_key)
        outcome: dict[str, str] = {}
        result: dict[str, Any] = {"mbid": None, "releaseYear": None, "album": None, "tags": [], "sources": outcome}

        found = self._attempt(outcome, "musicbrainz", lambda: self._mb_recording(artist, title))
        if found:
            result.update(found)
        if key:
            def lastfm() -> None:
                tags = self._lastfm("track.gettoptags", key, {"artist": artist, "track": title})
                result["tags"] += _lastfm_tags(tags.get("toptags"))

            self._attempt(outcome, "lastfm", lastfm)
        else:
            outcome["lastfm"] = "skipped"
        self._check(outcome)
        return result

    def _mb_recording(self, artist: str, title: str) -> dict[str, Any]:
        search = self._mb("recording", {"query": f"recording:{_lucene(title)} AND artist:{_lucene(artist)}", "limit": 50})
        wanted_title, wanted_artist = name_key(title), name_key(artist)
        matches = [
            r for r in search.get("recordings") or []
            if (r.get("score") or 0) >= MB_MIN_SCORE
            and name_key(r.get("title") or "") == wanted_title
            and any(name_key(c.get("name") or c.get("artist", {}).get("name") or "") == wanted_artist for c in r.get("artist-credit") or [] if isinstance(c, dict))
        ]
        if not matches:
            raise _NotFound()
        # The same song is often many recordings (studio, live, compilations): its year is the
        # earliest that isn't only on live releases, its album the earliest plain studio album.
        studio = [r for r in matches if not _live_only(r)] or matches
        years = [int(r["first-release-date"][:4]) for r in studio if re.match(r"^\d{4}", r.get("first-release-date") or "")]
        best = studio[0]
        albums = sorted(
            (
                (rel.get("date") or "9999", rel["title"])
                for r in studio
                for rel in r.get("releases") or []
                if rel.get("title")
                and (rel.get("release-group") or {}).get("primary-type") == "Album"
                and not (rel.get("release-group") or {}).get("secondary-types")
            ),
        )
        album = albums[0][1] if albums else None
        tags = [{"name": t["name"], "count": t.get("count") or 0, "source": "musicbrainz", "genre": False} for t in best.get("tags") or [] if t.get("name")]
        return {"mbid": best["id"], "releaseYear": min(years) if years else None, "album": album, "tags": tags}


def _live_only(recording: dict[str, Any]) -> bool:
    releases = recording.get("releases") or []
    return bool(releases) and all("Live" in ((rel.get("release-group") or {}).get("secondary-types") or []) for rel in releases)


def _lastfm_tags(block: Any) -> list[dict[str, Any]]:
    tags = (block or {}).get("tag") if isinstance(block, dict) else None
    if isinstance(tags, dict):
        tags = [tags]  # Last.fm sends a lone item without its list
    out = []
    for t in tags or []:
        if isinstance(t, dict) and t.get("name"):
            try:
                count = int(t.get("count") or 0)
            except (TypeError, ValueError):
                count = 0
            out.append({"name": t["name"], "count": count, "source": "lastfm", "genre": False})
    return out


def _lastfm_similar(block: Any) -> list[dict[str, Any]]:
    artists = (block or {}).get("artist") if isinstance(block, dict) else None
    if isinstance(artists, dict):
        artists = [artists]
    out = []
    for a in artists or []:
        if isinstance(a, dict) and a.get("name"):
            try:
                match = float(a.get("match") or 0)
            except (TypeError, ValueError):
                match = 0.0
            out.append({"name": a["name"], "match": max(0.0, min(1.0, match))})
    return out


def _merge_similar(first: list[dict[str, Any]], second: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Two lists of similar artists as one: each artist once, as alike as either says."""
    merged: dict[str, dict[str, Any]] = {}
    for a in first + second:
        k = name_key(a["name"])
        if k and (k not in merged or a["match"] > merged[k]["match"]):
            merged[k] = {"name": merged[k]["name"] if k in merged else a["name"], "match": a["match"]}
    return sorted(merged.values(), key=lambda a: -a["match"])


def _require_text(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 500:
        raise InvalidRequest(f"{field} must be a non-empty string")
    return value.strip()


def _optional_key(value: Any) -> str | None:
    if value is None or value == "":
        return None
    if not isinstance(value, str) or not _KEY.match(value.strip()):
        raise InvalidRequest("a Last.fm API key is 32 hexadecimal characters")
    return value.strip()
