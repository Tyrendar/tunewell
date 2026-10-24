"""Words to read along: a song's lyrics, or the subtitles of anything else (podcasts, talks,
video essays).

1. YouTube Music's lyrics (from Musixmatch and the like), line by line in time when it has
   that, otherwise as plain text.
2. Otherwise the video's subtitles from YouTube: ones people wrote first (in the video's own
   language if there are several), then YouTube's automatic captions in the original
   language. The subtitle languages there are come back too, so the person can pick another.

    {kind: "lyrics" | "subtitles" | "captions", synced, lines: [{startMs, endMs, text}],
     source, language, languages: [{code, name, auto}]}

`startMs` / `endMs` are None for lyrics without timing.
"""

from __future__ import annotations

import re
import sys
from typing import Any, Callable

from .errors import InvalidRequest, NetworkError, NotFound, SourceError

TIMEOUT_SECONDS = 10
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_LANGUAGE = re.compile(r"^[A-Za-z0-9_-]{1,20}$")
# Live chat replays are listed among subtitles; they aren't subtitles.
_NOT_SUBTITLES = {"live_chat"}

InfoReader = Callable[[str], dict[str, Any]]
Getter = Callable[..., Any]


def read_info(source_id: str) -> dict[str, Any]:
    """The video's details from YouTube (subtitle lists included), without downloading anything."""
    import yt_dlp

    from .audio import FAST_ARGS, classify, node_runtime
    from .ytdlp_log import YtDlpLogger

    options = {
        "quiet": True,
        "logger": YtDlpLogger(),
        "skip_download": True,
        # Only the subtitle lists are wanted: a video whose streams can't be read still has them.
        "ignore_no_formats_error": True,
        "noplaylist": True,
        "socket_timeout": TIMEOUT_SECONDS,
        "cachedir": False,
        "js_runtimes": node_runtime(),
    }
    url = f"https://www.youtube.com/watch?v={source_id}"
    # The fast client first (no JavaScript challenge; see audio.FAST_ARGS), then yt-dlp's usual ones.
    try:
        with yt_dlp.YoutubeDL({**options, "extractor_args": {"youtube": FAST_ARGS}}) as ydl:
            return ydl.extract_info(url, download=False) or {}
    except Exception as e:
        print(f"lyrics: {source_id}: {classify(e)}; asking YouTube's other clients", file=sys.stderr)
    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            return ydl.extract_info(url, download=False) or {}
    except Exception as e:
        raise classify(e) from e


def _get(url: str, **kwargs: Any) -> Any:
    import requests

    return requests.get(url, timeout=TIMEOUT_SECONDS, **kwargs)


class Lyrics:
    def __init__(self, music: Any, read: InfoReader = read_info, get: Getter = _get) -> None:
        # `music` is a YouTubeMusicSource (its ytmusicapi client); all three are injectable so
        # tests run without the network.
        self._music = music
        self._read = read
        self._get = get

    def lyrics(self, source_id: str, language: str | None = None) -> dict[str, Any]:
        """Lyrics, or subtitles when there are none. With `language`: those subtitles."""
        if not isinstance(source_id, str) or not _VIDEO_ID.match(source_id):
            raise InvalidRequest("not a valid YouTube video id")
        if language is not None and (not isinstance(language, str) or not _LANGUAGE.match(language)):
            raise InvalidRequest("not a valid language code")
        if language is None:
            found = self._song_lyrics(source_id)
            if found:
                return found
        return self._subtitles(source_id, language)

    def _song_lyrics(self, source_id: str) -> dict[str, Any] | None:
        from .youtube import _call

        try:
            watch = _call(lambda: self._music.client.get_watch_playlist(videoId=source_id, limit=1)) or {}
            browse_id = watch.get("lyrics")
            if not browse_id:
                return None  # not a song YouTube Music has lyrics for
            found = _call(lambda: self._music.client.get_lyrics(browse_id, timestamps=True))
        except NetworkError:
            raise
        except SourceError as e:  # the subtitles may still be there
            print(f"lyrics: {source_id}: YouTube Music's lyrics unavailable: {e}", file=sys.stderr)
            return None
        if not found:
            return None
        source = _source_name(found.get("source"))
        if found.get("hasTimestamps"):
            lines = [
                {"startMs": int(line.start_time), "endMs": int(line.end_time), "text": (line.text or "").strip()}
                for line in found.get("lyrics") or []
            ]
            lines = [line for line in lines if line["endMs"] >= line["startMs"]]
            if lines:
                return _result("lyrics", True, lines, source)
            return None
        text = found.get("lyrics")
        if not isinstance(text, str) or not text.strip():
            return None
        return _result("lyrics", False, [{"startMs": None, "endMs": None, "text": t.strip()} for t in text.strip().splitlines()], source)

    def _subtitles(self, source_id: str, language: str | None) -> dict[str, Any]:
        info = self._read(source_id)
        tracks = subtitle_tracks(info)
        if not tracks:
            raise NotFound("no lyrics or subtitles for this")
        chosen = next((t for t in tracks if t["code"] == language), None) if language else default_track(tracks, info.get("language"))
        if chosen is None:
            raise NotFound(f"no subtitles in {language}")
        url = next((f.get("url") for f in chosen["formats"] if f.get("ext") == "json3" and f.get("url")), None)
        if not url:
            raise NotFound("these subtitles can't be read")
        try:
            response = self._get(url, headers={"User-Agent": "Mozilla/5.0"})
        except Exception as e:
            raise NetworkError("couldn't reach YouTube's subtitles") from e
        if response.status_code != 200:
            raise SourceError(f"YouTube's subtitles answered {response.status_code}")
        try:
            lines = parse_json3(response.json())
        except ValueError as e:
            raise SourceError("YouTube's subtitles weren't readable") from e
        if not lines:
            raise NotFound("these subtitles are empty")
        result = _result("captions" if chosen["auto"] else "subtitles", True, lines, chosen["name"])
        result["language"] = chosen["code"]
        result["languages"] = [{k: t[k] for k in ("code", "name", "auto")} for t in tracks]
        return result


def subtitle_tracks(info: dict[str, Any]) -> list[dict[str, Any]]:
    """The subtitles people wrote (any language), then the automatic captions in the video's
    own language (YouTube also lists machine translations of those; they're left out)."""
    tracks = []
    for code, formats in (info.get("subtitles") or {}).items():
        if code not in _NOT_SUBTITLES and isinstance(formats, list) and formats:
            tracks.append({"code": code, "name": _name(formats, code), "auto": False, "formats": formats})
    auto = info.get("automatic_captions") or {}
    original = next((c for c in auto if c.endswith("-orig")), None) or (info.get("language") if info.get("language") in auto else None)
    if original and isinstance(auto.get(original), list) and auto[original]:
        name = _name(auto[original], original)
        tracks.append({"code": original, "name": f"{name} (automatic)", "auto": True, "formats": auto[original]})
    return tracks


def default_track(tracks: list[dict[str, Any]], language: Any) -> dict[str, Any]:
    """Written subtitles in the video's language, then in English, then any; else the captions."""
    written = [t for t in tracks if not t["auto"]]
    base = lambda code: code.split("-")[0].lower()  # noqa: E731
    for wanted in ([language] if isinstance(language, str) else []) + ["en"]:
        match = next((t for t in written if base(t["code"]) == base(wanted)), None)
        if match:
            return match
    return written[0] if written else tracks[0]


def parse_json3(data: Any) -> list[dict[str, Any]]:
    """YouTube's json3 subtitles as lines in time. Automatic captions build each line word by
    word across several events; those come out as one line each."""
    if not isinstance(data, dict):
        raise ValueError("not json3 subtitles")
    lines = []
    for event in data.get("events") or []:
        if not isinstance(event, dict) or not event.get("segs"):
            continue
        text = "".join(s.get("utf8", "") for s in event["segs"] if isinstance(s, dict))
        text = " ".join(text.replace(" ", " ").split())
        start = event.get("tStartMs")
        if not text or not isinstance(start, (int, float)):
            continue
        duration = event.get("dDurationMs") if isinstance(event.get("dDurationMs"), (int, float)) else 0
        lines.append({"startMs": int(start), "endMs": int(start + duration), "text": text})
    lines.sort(key=lambda line: line["startMs"])
    # A line ends when the next begins (automatic captions overlap while words appear).
    for line, after in zip(lines, lines[1:]):
        line["endMs"] = min(line["endMs"], after["startMs"]) if line["endMs"] > line["startMs"] else after["startMs"]
    return lines


def _name(formats: list[Any], code: str) -> str:
    name = next((f.get("name") for f in formats if isinstance(f, dict) and f.get("name")), None)
    return str(name) if name else code


def _source_name(source: Any) -> str | None:
    if not isinstance(source, str) or not source.strip():
        return None
    return re.sub(r"^\s*Source:\s*", "", source).strip() or None


def _result(kind: str, synced: bool, lines: list[dict[str, Any]], source: str | None) -> dict[str, Any]:
    return {"kind": kind, "synced": synced, "lines": lines, "source": source, "language": None, "languages": []}
