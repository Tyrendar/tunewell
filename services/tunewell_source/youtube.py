"""YouTube Music adapter.

Turns ytmusicapi responses into the app's source-agnostic track shape:

    {source, sourceId, title, artist, album, durationMs, artworkUrl, sourceUrl}

Nothing outside this module knows how YouTube structures its data.
"""

from __future__ import annotations

import json
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import requests
from ytmusicapi import YTMusic
from ytmusicapi.exceptions import YTMusicError

from .errors import InvalidRequest, NetworkError, NotFound, SourceError

SOURCE_ID = "youtube"
DEFAULT_LIMIT = 20
MAX_LIMIT = 50
MAX_QUERY_LENGTH = 200
HTTP_TIMEOUT_SECONDS = 10  # below the app's 20s request timeout, so we report first

_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
# Artist channel ids ("UC" + 22) and album ids ("MPREb_...").
_ARTIST_ID = re.compile(r"^(?:MPLA)?UC[A-Za-z0-9_-]{22}$")
_ALBUM_ID = re.compile(r"^MPRE[A-Za-z0-9_-]{4,60}$")
_PLAYLIST_ID = re.compile(r"^[A-Za-z0-9_-]{12,64}$")
POPULAR_LIMIT = 20
SIMILAR_LIMIT = 25
# "Search everything": how many of each kind.
ALL_LIMITS = {"artists": 10, "albums": 12, "playlists": 12}
PLAYLIST_PREVIEW_LIMIT = 200
APPEARS_ON_LIMIT = 20
# Videos searched alongside songs: much music on YouTube isn't catalogued as a "song".
VIDEO_LIMIT = 10
# A YouTube / YouTube Music link to one video (watch, youtu.be, Shorts, live, embed).
_LINK = re.compile(
    r"^(?:https?://)?(?:www\.|m\.|music\.)?"
    r"(?:youtube\.com/(?:watch\?(?:[^#\s]*&)?v=|shorts/|live/|embed/)|youtu\.be/)"
    r"([A-Za-z0-9_-]{11})(?:[?&#/].*)?$"
)
# Bracketed clutter in video titles: "(Official Video)", "[Lyric Video]", "(HD)", "(M/V)", ...
_VIDEO_NOISE = re.compile(
    r"\s*[(\[]\s*(?:official\s+)?(?:music\s+|lyrics?\s+)?"
    r"(?:video|audio|visuali[sz]er|lyrics?|mv|m/v|hd|hq|4k|official)\s*[)\]]",
    re.IGNORECASE,
)
_TOPIC_SUFFIX = " - Topic"  # auto-generated artist channels are named "Artist - Topic"


def make_client() -> YTMusic:
    """Unauthenticated client with a bounded HTTP timeout (library default is 30s)."""
    session = requests.Session()
    original = session.request

    def request_with_timeout(*args: Any, **kwargs: Any) -> requests.Response:
        kwargs.setdefault("timeout", HTTP_TIMEOUT_SECONDS)
        return original(*args, **kwargs)

    session.request = request_with_timeout  # type: ignore[method-assign]
    return YTMusic(requests_session=session)


class YouTubeMusicSource:
    def __init__(self, client: Any | None = None, channels: Any | None = None) -> None:
        # The client is injectable so tests can run without network access.
        self._client = client
        # Channel search (youtube_channel.YouTubeChannels): searched alongside, when given.
        self._channels = channels

    @property
    def client(self) -> Any:
        if self._client is None:
            self._client = make_client()
        return self._client

    def search(self, query: str, limit: int = DEFAULT_LIMIT) -> list[dict[str, Any]]:
        if not isinstance(query, str) or not query.strip():
            raise InvalidRequest("query is empty")
        if len(query) > MAX_QUERY_LENGTH:
            raise InvalidRequest(f"query is longer than {MAX_QUERY_LENGTH} characters")
        if not isinstance(limit, int) or not 1 <= limit <= MAX_LIMIT:
            raise InvalidRequest(f"limit must be between 1 and {MAX_LIMIT}")

        # A pasted link finds exactly that video, whatever it is.
        link = video_id_from_link(query)
        if link:
            return [self.get_track(link)]

        q = query.strip()
        # Songs and videos in parallel: much music on YouTube exists only as videos.
        with ThreadPoolExecutor(max_workers=2) as pool:
            songs_job = pool.submit(_call, lambda: self.client.search(q, filter="songs", limit=limit))
            videos_job = pool.submit(_call, lambda: self.client.search(q, filter="videos", limit=VIDEO_LIMIT))
            songs_raw = songs_job.result()
            try:
                videos_raw = videos_job.result()
            except Exception as e:  # videos are extra: songs alone still answer the search
                print(f"youtube: video search failed: {e!r}", file=sys.stderr)
                videos_raw = []
        songs = [t for t in (normalize_song_item(i) for i in songs_raw or []) if t is not None][:limit]
        videos = [t for t in (normalize_video_item(i) for i in videos_raw or []) if t is not None]
        return merge_results(q, songs, videos)

    def search_all(self, query: str) -> dict[str, Any]:
        """Songs (and videos), artists, albums and playlists matching the query, searched in parallel.

        Songs are required (their failure is the search's failure); the other kinds are extras.
        A pasted video link finds that video; a pasted playlist link finds that playlist.
        """
        empty = {"songs": [], "artists": [], "albums": [], "playlists": [], "channels": []}
        if self._channels is not None and isinstance(query, str):
            from .youtube_channel import channel_url_from_link

            if channel_url_from_link(query):  # a pasted channel link finds that channel
                return {**empty, "channels": self._channels.search(query)}
        if isinstance(query, str) and video_id_from_link(query) is None and "list=" in query:
            from .youtube_playlist import playlist_id_from

            preview = self.get_playlist(playlist_id_from(query), limit=1)
            preview.pop("tracks", None)
            preview.pop("truncated", None)
            return {**empty, "playlists": [_playlist_summary_of(preview)]}
        with ThreadPoolExecutor(max_workers=5) as pool:
            songs_job = pool.submit(self.search, query)  # validates; songs + videos, merged as before
            q = query.strip() if isinstance(query, str) else ""
            jobs = {kind: pool.submit(_call, lambda kind=kind: self.client.search(q, filter=kind, limit=ALL_LIMITS[kind])) for kind in ALL_LIMITS}
            channels_job = pool.submit(self._channels.search, q) if self._channels is not None and q else None
            songs = songs_job.result()
            if video_id_from_link(query):
                return {**empty, "songs": songs}
            raw = {kind: _optional(job, [], f"{kind} search") or [] for kind, job in jobs.items()}
            channels = _optional(channels_job, [], "channel search") if channels_job else []
        return {
            "channels": channels,
            "songs": songs,
            "artists": [a for a in (_artist_summary(r) for r in raw["artists"]) if a][: ALL_LIMITS["artists"]],
            "albums": [r for r in (_album_result(i) for i in raw["albums"]) if r][: ALL_LIMITS["albums"]],
            "playlists": [p for p in (_playlist_result(i) for i in raw["playlists"]) if p][: ALL_LIMITS["playlists"]],
        }

    def get_playlist(self, playlist_id: str, limit: int = PLAYLIST_PREVIEW_LIMIT) -> dict[str, Any]:
        """A public playlist's details and (up to `limit`) playable songs, for browsing without importing."""
        if not isinstance(playlist_id, str) or not _PLAYLIST_ID.match(playlist_id.removeprefix("VL")):
            raise InvalidRequest("not a valid YouTube playlist id")
        pid = playlist_id.removeprefix("VL")
        raw = _call(lambda: self.client.get_playlist(pid, limit=limit))
        if not isinstance(raw, dict) or not _text(raw.get("title")):
            raise SourceError("unexpected response from YouTube Music")
        tracks = [t for t in (normalize_song_item(i) for i in raw.get("tracks") or []) if t]
        listed = len(raw.get("tracks") or [])
        if not tracks:
            print(f"youtube: playlist {pid}: YouTube Music listed {listed} songs, none playable", file=sys.stderr)
        if not tracks and listed:
            # YouTube Music sometimes lists a playlist's songs without their video ids (all
            # "unavailable"); the YouTube page has them: read them there, as importing does.
            tracks = _preview_with_ytdlp(pid, limit)
            listed = len(tracks)
        author = raw.get("author")
        count = raw.get("trackCount")
        count = count if isinstance(count, int) else None
        return {
            "id": pid,
            "title": _text(raw["title"]),
            "author": _text(author.get("name")) if isinstance(author, dict) else (_text(author) or None),
            "description": _text(raw.get("description")) or None,
            "artworkUrl": largest_thumbnail(raw.get("thumbnails")),
            "trackCount": count,
            "tracks": tracks,
            "truncated": bool(count and count > listed),
        }

    def find_artist(self, name: str) -> dict[str, Any]:
        """The artist with this name (exact name preferred), as {id, name, artworkUrl}."""
        if not isinstance(name, str) or not name.strip():
            raise InvalidRequest("artist name is empty")
        if len(name) > MAX_QUERY_LENGTH:
            raise InvalidRequest(f"name is longer than {MAX_QUERY_LENGTH} characters")
        raw = _call(lambda: self.client.search(name.strip(), filter="artists", limit=5)) or []
        found = [
            {"id": r["browseId"], "name": _text(r.get("artist") or r.get("title")), "artworkUrl": largest_thumbnail(r.get("thumbnails"))}
            for r in raw
            if isinstance(r, dict) and isinstance(r.get("browseId"), str) and _ARTIST_ID.match(r["browseId"])
        ]
        wanted = _words(name)
        for artist in found:
            if _words(artist["name"]) == wanted:
                return artist
        if found:
            return found[0]
        raise NotFound(f"no artist named {name.strip()!r} on YouTube Music")

    def get_artist(self, artist_id: str) -> dict[str, Any]:
        """An artist's page: popular songs, albums, singles, songs they appear on, similar artists."""
        if not isinstance(artist_id, str) or not _ARTIST_ID.match(artist_id):
            raise InvalidRequest("not a valid YouTube Music artist id")
        raw = self._artist(artist_id)
        name = _text(raw["name"])
        own_id = raw.get("channelId") or artist_id
        songs = raw.get("songs") or {}
        page_songs = [t for t in (normalize_song_item(i) for i in songs.get("results") or []) if t]

        # Extras in parallel, each optional: the full popular list and songs the artist is credited on.
        def more_popular():
            browse = songs.get("browseId")
            if not browse:
                return page_songs
            playlist = _call(lambda: self.client.get_playlist(browse, limit=POPULAR_LIMIT)) or {}
            return [t for t in (normalize_song_item(i) for i in playlist.get("tracks") or []) if t] or page_songs

        def credited():
            found = _call(lambda: self.client.search(name, filter="songs", limit=50)) or []
            return [t for t in (normalize_song_item(i) for i in found) if t]

        with ThreadPoolExecutor(max_workers=2) as pool:
            popular_job, credited_job = pool.submit(more_popular), pool.submit(credited)
            popular = _optional(popular_job, page_songs, "popular songs")
            credits = _optional(credited_job, [], "appears-on search")

        popular = _unique(popular)[:POPULAR_LIMIT]
        shown = {t["sourceId"] for t in popular}
        appears_on = [
            t for t in _unique(credits)
            if t["sourceId"] not in shown and _credited_not_first(t, own_id, name)
        ][:APPEARS_ON_LIMIT]

        return {
            "id": own_id,
            "name": name,
            "description": (_text(raw.get("description")) or None),
            "artworkUrl": largest_thumbnail(raw.get("thumbnails")),
            "popular": popular,
            "albums": _releases((raw.get("albums") or {}).get("results"), "Album"),
            "singles": _releases((raw.get("singles") or {}).get("results"), "Single"),
            "appearsOn": appears_on,
            "related": [
                {"id": r["browseId"], "name": _text(r.get("title")), "artworkUrl": largest_thumbnail(r.get("thumbnails"))}
                for r in (raw.get("related") or {}).get("results") or []
                if isinstance(r, dict) and isinstance(r.get("browseId"), str) and _ARTIST_ID.match(r["browseId"]) and _text(r.get("title"))
            ],
        }

    def _artist(self, artist_id: str) -> dict[str, Any]:
        """YouTube Music's artist page. A channel that isn't a music artist (a podcast, a video
        essayist) is NotFound, so the app shows it as a channel instead; anything else that
        goes wrong is tried once more (a dropped connection, a half-read answer) and then
        reported as it is, never as "not an artist"."""
        cause: Exception = ValueError("no answer")
        for attempt in (1, 2):
            if attempt == 2:
                print(f"youtube: artist {artist_id}: {cause!r}; trying again", file=sys.stderr)
            try:
                raw = self.client.get_artist(artist_id)
                if isinstance(raw, dict) and _text(raw.get("name")):
                    return raw
                cause = ValueError("an artist page without a name")
            except KeyError as e:
                if e.args and e.args[0] == "musicImmersiveHeaderRenderer":
                    # ytmusicapi knows one artist header; YouTube also sends others (by region,
                    # or trying out new layouts), and channels that aren't artists have their own.
                    return self._artist_any_header(artist_id)
                cause = e
            except SourceError:
                raise
            except Exception as e:
                cause = e
        raise (_translated(cause) or SourceError("unexpected response from YouTube Music")) from cause

    def _artist_any_header(self, artist_id: str) -> dict[str, Any]:
        """An artist page whose header ytmusicapi doesn't read: the name and picture from
        whatever header it has, the sections (songs, albums, singles, similar artists) the way
        ytmusicapi reads them. No music on it: a channel that isn't a music artist."""
        from ytmusicapi.navigation import MUSIC_SHELF, NAVIGATION_BROWSE_ID, SECTION_LIST, SINGLE_COLUMN_TAB, TAB_CONTENT, TITLE, TWO_COLUMN_RENDERER, nav
        from ytmusicapi.parsers.playlists import parse_playlist_items

        response = _call(lambda: self.client._send_request("browse", {"browseId": artist_id}))
        try:
            results = nav(response, SINGLE_COLUMN_TAB + SECTION_LIST, True)
            if results is None:
                results = nav(response, [*TWO_COLUMN_RENDERER, *TAB_CONTENT, *SECTION_LIST], True) or []
            header = next(iter((response.get("header") or {}).values()), {})
            raw: dict[str, Any] = {
                "name": _header_title(header), "channelId": artist_id, "description": None,
                "thumbnails": _first_list(header, "thumbnails"), "songs": {"browseId": None},
            }
            if results and "musicShelfRenderer" in results[0]:
                shelf = nav(results[0], MUSIC_SHELF)
                raw["songs"]["browseId"] = nav(shelf, TITLE + NAVIGATION_BROWSE_ID, True)
                raw["songs"]["results"] = parse_playlist_items(shelf.get("contents") or [])
            raw.update(self.client.parser.parse_channel_contents(results))
        except (KeyError, IndexError, TypeError, ValueError, AttributeError) as e:
            print(f"youtube: artist {artist_id}: unknown page layout: {e!r}", file=sys.stderr)
            raise SourceError("unexpected response from YouTube Music") from e
        has_music = any((raw.get(k) or {}).get("results") for k in ("songs", "albums", "singles"))
        if not has_music or not _text(raw["name"]):
            raise NotFound("this channel isn't a music artist")
        print(f"youtube: artist {artist_id}: read a {next(iter(response.get('header') or {}), 'missing')} header", file=sys.stderr)
        return raw

    def similar_tracks(self, source_id: str) -> list[dict[str, Any]]:
        """Songs like this one (YouTube Music's song radio), without the song itself."""
        if not isinstance(source_id, str) or not _VIDEO_ID.match(source_id):
            raise InvalidRequest("not a valid YouTube video id")
        raw = _call(lambda: self.client.get_watch_playlist(videoId=source_id, radio=True, limit=SIMILAR_LIMIT)) or {}
        tracks = [t for t in (normalize_song_item(i) for i in raw.get("tracks") or []) if t]
        similar = [t for t in _unique(tracks) if t["sourceId"] != source_id]
        if not similar:
            # YouTube Music's radio sometimes answers with just the song itself; YouTube's own
            # Mix for the song is a good stand-in.
            similar = [t for t in _unique(_mix_with_ytdlp(source_id, SIMILAR_LIMIT)) if t["sourceId"] != source_id]
        return similar

    def discover(self) -> dict[str, Any]:
        """New releases (with their artists), trending songs and top songs, from YouTube Music's Explore."""
        raw = _call(lambda: self.client.get_explore()) or {}
        releases = []
        for r in raw.get("new_releases") or []:
            for release in _releases([r], "Album"):
                release["artistRefs"] = _artist_refs(r, _strip_topic)
                releases.append(release)

        def songs(section):
            items = (raw.get(section) or {}).get("items") or []
            return _unique([t for t in (normalize_song_item(i) for i in items) if t])

        return {"newReleases": releases, "trending": songs("trending"), "topSongs": songs("top_songs")}

    def get_album(self, album_id: str) -> dict[str, Any]:
        """An album (or single/EP) with its playable tracks."""
        if not isinstance(album_id, str) or not _ALBUM_ID.match(album_id):
            raise InvalidRequest("not a valid YouTube Music album id")
        raw = _call(lambda: self.client.get_album(album_id))
        if not isinstance(raw, dict) or not _text(raw.get("title")):
            raise SourceError("unexpected response from YouTube Music")
        cover = largest_thumbnail(raw.get("thumbnails"))
        title = _text(raw["title"])
        tracks = []
        for item in raw.get("tracks") or []:
            track = normalize_song_item(item)
            if track is not None:
                track["artworkUrl"] = track["artworkUrl"] or cover  # album tracks come without their own art
                track["album"] = track["album"] or title
                tracks.append(track)
        return {
            "id": album_id,
            "title": title,
            "kind": _text(raw.get("type")) or None,
            "year": _text(raw.get("year")) or None,
            "artistRefs": _artist_refs(raw, _strip_topic),
            "artworkUrl": cover,
            "tracks": tracks,
        }

    def loudness(self, source_id: str) -> dict[str, Any]:
        """How loud a song is, as YouTube measures it for its own volume levelling: {loudnessDb}
        (decibels above YouTube's reference level; null when not given)."""
        if not isinstance(source_id, str) or not _VIDEO_ID.match(source_id.strip()):
            raise InvalidRequest("not a video id")
        song = _call(lambda: self.client.get_song(source_id.strip()))
        db = loudness_of(song)
        print(f"youtube: loudness of {source_id.strip()}: {db} dB", file=sys.stderr)
        return {"loudnessDb": db}

    def get_track(self, source_id: str) -> dict[str, Any]:
        if not isinstance(source_id, str) or not _VIDEO_ID.match(source_id):
            raise InvalidRequest("not a valid YouTube video id")
        # The "watch next" endpoint (what YouTube Music uses for its up-next
        # list) has song metadata including album. The player endpoint
        # (get_song) is bot-checked for unauthenticated clients, and its
        # refusals look like "track unavailable" when they aren't.
        watch = _call(lambda: self.client.get_watch_playlist(videoId=source_id, limit=1))
        tracks = watch.get("tracks") if isinstance(watch, dict) else None
        for item in tracks or []:
            # The response is a queue starting at the requested track; match by id
            # rather than trusting position (YouTube can substitute a related version).
            if isinstance(item, dict) and item.get("videoId") == source_id:
                track = normalize_song_item(item)
                if track is not None:
                    # Not a catalogued song (a music video or an upload): tidy it like a video result.
                    video_type = item.get("videoType")
                    if video_type and video_type != "MUSIC_VIDEO_TYPE_ATV":
                        refs = _artist_refs(item, _channel_name)
                        track["title"] = clean_video_title(track["title"], [r["name"] for r in refs])
                        if refs:
                            track["artistRefs"] = refs
                            track["artist"] = ", ".join(r["name"] for r in refs)
                    return track
        # Ambiguous: YouTube answered without this track. That is not proof the track
        # is gone, so it is deliberately not NotFound.
        raise SourceError("YouTube Music did not return this track")


def _read_mix(video_id: str) -> dict[str, Any]:
    """YouTube's Mix for a song (the playlist page can't show mixes; the watch page can)."""
    import yt_dlp

    from .ytdlp_log import YtDlpLogger

    options = {"quiet": True, "logger": YtDlpLogger(), "skip_download": True, "extract_flat": "in_playlist", "lazy_playlist": True}
    url = f"https://www.youtube.com/watch?v={video_id}&list=RD{video_id}"
    return yt_dlp.YoutubeDL(options).extract_info(url, download=False, process=False)


def _mix_with_ytdlp(video_id: str, limit: int) -> list[dict[str, Any]]:
    """Up to `limit` songs of the song's YouTube Mix; none if it can't be read."""
    from itertools import islice

    from .youtube_playlist import normalize_entry

    try:
        entries = _read_mix(video_id).get("entries") or []
        songs = [t for t, _why in (normalize_entry(e) for e in islice(entries, limit + 5)) if t]
        print(f"youtube: similar to {video_id}: {len(songs)} songs from its YouTube Mix", file=sys.stderr)
        return songs[: limit + 1]  # +1: the song itself usually comes first
    except Exception as e:
        print(f"youtube: reading the Mix for {video_id} failed: {e!r}", file=sys.stderr)
        return []


def _preview_with_ytdlp(playlist_id: str, limit: int) -> list[dict[str, Any]]:
    """Up to `limit` playable songs of a playlist, read from its YouTube page (yt-dlp)."""
    from itertools import islice

    from .youtube_playlist import _read_with_ytdlp, normalize_entry

    try:
        info = _read_with_ytdlp(playlist_id)
        entries = info.get("entries") or []
        tracks = []
        # Unavailable videos are skipped, so look a little further than `limit`.
        for entry in islice(entries, limit * 2):
            track, _why = normalize_entry(entry)
            if track:
                tracks.append(track)
                if len(tracks) >= limit:
                    break
        print(f"youtube: playlist {playlist_id}: {len(tracks)} songs read from its YouTube page ({info.get('title')!r}, {info.get('playlist_count')} listed)", file=sys.stderr)
        return tracks
    except Exception as e:  # the preview then just shows no songs, as before
        print(f"youtube: reading playlist {playlist_id} with yt-dlp failed: {e!r}", file=sys.stderr)
        return []


#: The audio format the app plays when YouTube has it (Opus, about 160 kbps).
_PLAYED_ITAG = 251


def loudness_of(song: Any) -> float | None:
    """The loudness YouTube gives a song's audio formats: the played format's (they barely differ)."""
    formats = (song.get("streamingData") or {}).get("adaptiveFormats") if isinstance(song, dict) else None
    audio = [f for f in formats or [] if isinstance(f, dict) and str(f.get("mimeType", "")).startswith("audio/")
             and isinstance(f.get("loudnessDb"), (int, float))]
    if not audio:
        return None
    played = next((f for f in audio if f.get("itag") == _PLAYED_ITAG), audio[0])
    return round(float(played["loudnessDb"]), 2)


def _call(fn):
    """Runs a ytmusicapi call, translating its failures into protocol errors."""
    try:
        return fn()
    except Exception as e:
        error = _translated(e)
        if error is None:
            raise
        raise error from e


def _translated(e: Exception) -> SourceError | None:
    """The protocol error for a ytmusicapi failure (None: not one of its failures)."""
    if isinstance(e, (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError)):
        # The cause (DNS, TLS, proxy, a dropped connection...) goes to the log; the UI gets the plain message.
        print(f"youtube music: request failed: {e!r}", file=sys.stderr)
        return NetworkError("could not reach YouTube Music")
    if isinstance(e, YTMusicError):
        return SourceError(f"YouTube Music rejected the request: {_first_line(e)}")
    if isinstance(e, (json.JSONDecodeError, KeyError, IndexError, TypeError, ValueError, AttributeError)):
        # The response wasn't what ytmusicapi expected: a proxy/captive-portal page,
        # or YouTube changed its format (update ytmusicapi).
        return SourceError("unexpected response from YouTube Music")
    return None


def _header_title(header: Any) -> str:
    """A page header's title, whichever of YouTube's header layouts it is."""
    if not isinstance(header, dict):
        return ""
    for key in ("title", "pageTitle"):
        title = header.get(key)
        if isinstance(title, str):
            return title
        if isinstance(title, dict):
            runs = title.get("runs")
            if isinstance(runs, list) and runs and isinstance(runs[0], dict):
                return "".join(r.get("text", "") for r in runs if isinstance(r, dict))
            for k in ("simpleText", "content"):
                if isinstance(title.get(k), str):
                    return title[k]
    for value in header.values():  # a header wrapped in another (pageHeaderRenderer -> content -> ...)
        if isinstance(value, dict):
            found = _header_title(value)
            if found:
                return found
    return ""


def _first_list(value: Any, key: str) -> list[Any] | None:
    """The first list under `key` anywhere inside `value`."""
    if isinstance(value, dict):
        if isinstance(value.get(key), list):
            return value[key]
        for v in value.values():
            found = _first_list(v, key)
            if found is not None:
                return found
    elif isinstance(value, list):
        for v in value:
            found = _first_list(v, key)
            if found is not None:
                return found
    return None


def _optional(job, fallback, what: str):
    """The result of an optional extra request, or the fallback if it failed (in any way:
    an extra must never fail the request it's part of)."""
    try:
        return job.result()
    except SourceError as e:
        print(f"youtube: {what} unavailable: {e}", file=sys.stderr)
        return fallback
    except Exception as e:
        print(f"youtube: {what} failed unexpectedly: {e!r}", file=sys.stderr)
        return fallback


def _unique(tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    return [t for t in tracks if not (t["sourceId"] in seen or seen.add(t["sourceId"]))]


def _credited_not_first(track: dict[str, Any], artist_id: str, name: str) -> bool:
    """The artist is credited on the track, but isn't its main (first) artist."""
    refs = track.get("artistRefs") or []
    def is_artist(ref):
        return ref["id"] == artist_id if ref["id"] else _words(ref["name"]) == _words(name)
    return len(refs) > 1 and not is_artist(refs[0]) and any(is_artist(r) for r in refs[1:])


def _artist_summary(r: Any) -> dict[str, Any] | None:
    if not isinstance(r, dict) or not isinstance(r.get("browseId"), str) or not _ARTIST_ID.match(r["browseId"]):
        return None
    name = _text(r.get("artist") or r.get("title"))
    return {"id": r["browseId"], "name": name, "artworkUrl": largest_thumbnail(r.get("thumbnails"))} if name else None


def _album_result(r: Any) -> dict[str, Any] | None:
    found = _releases([r], "Album")
    if not found:
        return None
    found[0]["artistRefs"] = _artist_refs(r, _strip_topic)
    return found[0]


def _playlist_result(r: Any) -> dict[str, Any] | None:
    """A playlist search result: {id, title, author, trackCount, artworkUrl}."""
    if not isinstance(r, dict) or not isinstance(r.get("browseId"), str) or not _text(r.get("title")):
        return None
    from .youtube_playlist import _PUBLIC_PREFIXES

    browse = r["browseId"]
    pid = browse.removeprefix("VL")
    # A playlist page ("VL...") or a known playlist id; not a channel ("UC...") or an album ("MPRE...").
    if not _PLAYLIST_ID.match(pid) or not (browse.startswith("VL") or pid.startswith(_PUBLIC_PREFIXES)):
        return None
    count = r.get("itemCount")
    return {
        "id": pid,
        "title": _text(r["title"]),
        "author": _text(r.get("author")) or None,
        "trackCount": count if isinstance(count, int) else None,
        "artworkUrl": largest_thumbnail(r.get("thumbnails")),
    }


def _playlist_summary_of(p: dict[str, Any]) -> dict[str, Any]:
    return {k: p.get(k) for k in ("id", "title", "author", "trackCount", "artworkUrl")}


def _releases(items: Any, default_kind: str) -> list[dict[str, Any]]:
    """Albums or singles from an artist page."""
    out = []
    for r in items or []:
        if isinstance(r, dict) and isinstance(r.get("browseId"), str) and _ALBUM_ID.match(r["browseId"]) and _text(r.get("title")):
            out.append({
                "id": r["browseId"],
                "title": _text(r["title"]),
                "kind": _text(r.get("type")) or default_kind,
                "year": _text(r.get("year")) or None,
                "artworkUrl": largest_thumbnail(r.get("thumbnails")),
            })
    return out


def video_id_from_link(text: Any) -> str | None:
    """The video id in a YouTube / YouTube Music link, or None for ordinary search words."""
    if not isinstance(text, str):
        return None
    match = _LINK.match(text.strip())
    return match.group(1) if match else None


def clean_video_title(title: str, artists: list[str]) -> str:
    """'Radiohead - Karma Police (Official Video)' by Radiohead -> 'Karma Police'."""
    cleaned = _VIDEO_NOISE.sub("", title).strip()
    for artist in artists:
        for dash in (" - ", " \u2013 ", " \u2014 "):
            prefix = f"{artist}{dash}"
            if artist and cleaned.lower().startswith(prefix.lower()):
                cleaned = cleaned[len(prefix):].strip()
    return cleaned or title


def _channel_name(name: str) -> str:
    """'Radiohead - Topic' / 'RadioheadVEVO' -> 'Radiohead'."""
    name = _strip_topic(name)
    return name[:-4].strip() if name.endswith("VEVO") and len(name) > 4 else name


def normalize_video_item(item: Any) -> dict[str, Any] | None:
    """One ytmusicapi video search result -> track dict (channel as artist, clutter removed)."""
    if not isinstance(item, dict) or not item.get("videoId") or not _text(item.get("title")):
        return None
    refs = _artist_refs(item, _channel_name)
    seconds = item.get("duration_seconds")
    if not isinstance(seconds, (int, float)):
        seconds = parse_duration(item.get("duration"))
    return _track(
        video_id=item["videoId"],
        title=clean_video_title(_text(item["title"]), [r["name"] for r in refs]),
        artist_refs=refs,
        album=None,
        seconds=seconds,
        thumbnails=item.get("thumbnails"),
    )


def _words(text: str) -> str:
    """Lower case, no accents, letters/digits only (any script)."""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return " ".join(re.findall(r"\w+", text))


def merge_results(query: str, songs: list[dict[str, Any]], videos: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Songs then videos, ranked by how many of the searched words each result contains
    (ties keep YouTube's order, songs first). Videos that just repeat a listed song go."""

    def key(t):
        return (_words(t["title"]), _words((t["artist"] or "").split(",")[0]))

    song_ids = {t["sourceId"] for t in songs}
    song_keys = {key(t) for t in songs}
    extra = [v for v in videos if v["sourceId"] not in song_ids and key(v) not in song_keys]

    wanted = set(_words(query).split())

    def coverage(t):
        found = set(_words(f'{t["title"]} {t["artist"] or ""}').split())
        return len(wanted & found) / len(wanted) if wanted else 0.0

    combined = songs + extra
    order = sorted(range(len(combined)), key=lambda i: (-coverage(combined[i]), i))
    return [combined[i] for i in order]


def normalize_song_item(item: Any) -> dict[str, Any] | None:
    """One ytmusicapi song (search result or watch-playlist track) -> track dict,
    or None if it can't be played.

    The two shapes differ slightly: search has `thumbnails` + `duration_seconds`,
    watch tracks have `thumbnail` + `length` ("4:23").
    """
    if not isinstance(item, dict):
        return None
    video_id = item.get("videoId")
    title = _text(item.get("title"))
    if not video_id or not title or item.get("isAvailable") is False:
        return None

    refs = _artist_refs(item, _strip_topic)
    album = item.get("album")
    seconds = item.get("duration_seconds")
    if not isinstance(seconds, (int, float)):
        seconds = parse_duration(item.get("duration") or item.get("length"))

    return _track(
        video_id=video_id,
        title=title,
        artist_refs=refs,
        album=_text(album.get("name")) if isinstance(album, dict) else None,
        seconds=seconds,
        thumbnails=item.get("thumbnails") or item.get("thumbnail"),
    )


def _artist_refs(item: dict[str, Any], clean) -> list[dict[str, Any]]:
    """The credited artists of an item, cleaned, each with its channel id when known."""
    refs = []
    for a in item.get("artists") or []:
        if isinstance(a, dict) and (name := clean(_text(a.get("name")))):
            artist_id = a.get("id")
            refs.append({"name": name, "id": artist_id if isinstance(artist_id, str) and artist_id else None})
    return refs


def _track(*, video_id, title, artist_refs, album, seconds, thumbnails) -> dict[str, Any]:
    return {
        "source": SOURCE_ID,
        "sourceId": video_id,
        "title": title,
        "artist": ", ".join(r["name"] for r in artist_refs) or None,
        "artistRefs": artist_refs,
        "album": album,
        "durationMs": int(round(seconds * 1000)) if seconds and seconds > 0 else None,
        "artworkUrl": largest_thumbnail(thumbnails),
        "sourceUrl": f"https://music.youtube.com/watch?v={video_id}",
    }


def largest_thumbnail(thumbnails: Any) -> str | None:
    candidates = [t for t in thumbnails or [] if isinstance(t, dict) and t.get("url")]
    if not candidates:
        return None
    best = max(candidates, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
    return best["url"]


def parse_duration(text: Any) -> float | None:
    """'4:19' -> 259, '1:02:03' -> 3723; anything else -> None."""
    if not isinstance(text, str) or not re.fullmatch(r"\d+(:\d{1,2}){1,2}", text.strip()):
        return None
    total = 0
    for part in text.strip().split(":"):
        total = total * 60 + int(part)
    return float(total)


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _strip_topic(name: str) -> str:
    return name[: -len(_TOPIC_SUFFIX)] if name.endswith(_TOPIC_SUFFIX) else name


def _first_line(e: Exception) -> str:
    return (str(e).splitlines() or [type(e).__name__])[0]
