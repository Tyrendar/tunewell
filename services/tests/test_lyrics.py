import json
import os
import unittest
from pathlib import Path

from ytmusicapi.models.lyrics import LyricLine

from tunewell_source.errors import InvalidRequest, NetworkError, NotFound
from unittest import mock

from yt_dlp.utils import DownloadError

from tunewell_source.audio import FAST_CLIENTS
from tunewell_source.lyrics import Lyrics, default_track, parse_json3, read_info, subtitle_tracks

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
SONG = "nbCOAPR33ME"
VIDEO = "PXbVn-f_wuM"


class FakeClient:
    def __init__(self, lyrics_id="MPLYt_x", found=None, error=None):
        self.lyrics_id = lyrics_id
        self.found = found
        self.error = error
        self.calls = []

    def get_watch_playlist(self, videoId, limit):
        self.calls.append(("watch", videoId))
        if self.error:
            raise self.error
        return {"tracks": [], "lyrics": self.lyrics_id}

    def get_lyrics(self, browse_id, timestamps):
        self.calls.append(("lyrics", browse_id, timestamps))
        return self.found


class FakeMusic:
    def __init__(self, client):
        self.client = client


class FakeResponse:
    def __init__(self, status, body):
        self.status_code = status
        self.body = body

    def json(self):
        return self.body


def subs(code, name, url="https://youtube.com/api/timedtext?x"):
    return [{"ext": "vtt", "url": url + "&fmt=vtt", "name": name}, {"ext": "json3", "url": url + "&fmt=json3", "name": name}]


INFO = {
    "language": "en",
    "subtitles": {"en": subs("en", "English", "https://s/en"), "de": subs("de", "German", "https://s/de"), "live_chat": [{"ext": "json"}]},
    "automatic_captions": {"en-orig": subs("en-orig", "English (Original)", "https://a/en"), "fr": subs("fr", "French")},
}

JSON3 = {"events": [
    {"tStartMs": 0, "dDurationMs": 1000, "segs": [{"utf8": "\n"}]},  # a line break only: nothing to show
    {"tStartMs": 5040, "dDurationMs": 4720, "segs": [{"utf8": "That's not an empty hook, \nbut a "}, {"utf8": "real thing"}]},
    {"tStartMs": 1120, "dDurationMs": 3920, "segs": [{"utf8": "Hey wake up!"}]},
    {"tStartMs": 9760, "dDurationMs": 2000, "segs": [{"utf8": "  "}]},
    {"tStartMs": 9900, "dDurationMs": 0, "segs": [{"utf8": "Last"}]},
]}


def subtitles_source(info=INFO, body=JSON3, status=200, client=None):
    gets = []

    def get(url, **kwargs):
        gets.append(url)
        return FakeResponse(status, body)

    source = Lyrics(FakeMusic(client or FakeClient(lyrics_id=None)), read=lambda _id: info, get=get)
    return source, gets


class SongLyricsTests(unittest.TestCase):
    def test_timed_lyrics_from_youtube_music(self):
        client = FakeClient(found={"lyrics": [LyricLine("♪", 0, 26700, 1), LyricLine(" Karma police ", 26700, 30970, 2)], "source": "Source: Musixmatch", "hasTimestamps": True})
        result = Lyrics(FakeMusic(client), read=lambda _id: self.fail("songs with lyrics don't need subtitles")).lyrics(SONG)
        self.assertEqual(result["kind"], "lyrics")
        self.assertTrue(result["synced"])
        self.assertEqual(result["source"], "Musixmatch")
        self.assertEqual(result["lines"][1], {"startMs": 26700, "endMs": 30970, "text": "Karma police"})
        self.assertIn(("lyrics", "MPLYt_x", True), client.calls)

    def test_plain_lyrics_keep_their_verses(self):
        client = FakeClient(found={"lyrics": "We're no strangers\nto love\n\nYou know the rules", "source": None, "hasTimestamps": False})
        result = Lyrics(FakeMusic(client)).lyrics(SONG)
        self.assertFalse(result["synced"])
        self.assertEqual([line["text"] for line in result["lines"]], ["We're no strangers", "to love", "", "You know the rules"])
        self.assertEqual(result["lines"][0]["startMs"], None)

    def test_without_lyrics_the_subtitles_are_read(self):
        source, gets = subtitles_source(client=FakeClient(lyrics_id=None))
        self.assertEqual(source.lyrics(VIDEO)["kind"], "subtitles")
        self.assertEqual(gets, ["https://s/en&fmt=json3"])

    def test_youtube_music_refusing_still_tries_the_subtitles_but_offline_is_offline(self):
        from tunewell_source.errors import SourceError

        source, _ = subtitles_source(client=FakeClient(error=SourceError("YouTube Music rejected the request")))
        self.assertEqual(source.lyrics(VIDEO)["kind"], "subtitles")
        offline, _ = subtitles_source(client=FakeClient(error=NetworkError("could not reach YouTube Music")))
        with self.assertRaises(NetworkError):
            offline.lyrics(VIDEO)

    def test_bad_requests(self):
        source, _ = subtitles_source()
        for bad in ["", "short", None, "../../etc/passwd"]:
            with self.assertRaises(InvalidRequest):
                source.lyrics(bad)
        with self.assertRaises(InvalidRequest):
            source.lyrics(VIDEO, "en&evil=1")


class SubtitleTests(unittest.TestCase):
    def test_written_subtitles_in_the_videos_language_come_first_and_the_others_are_offered(self):
        source, _ = subtitles_source()
        result = source.lyrics(VIDEO)
        self.assertEqual((result["kind"], result["language"], result["source"]), ("subtitles", "en", "English"))
        self.assertEqual(result["languages"], [
            {"code": "en", "name": "English", "auto": False},
            {"code": "de", "name": "German", "auto": False},
            {"code": "en-orig", "name": "English (Original) (automatic)", "auto": True},
        ])

    def test_another_language_on_request_and_automatic_captions(self):
        source, gets = subtitles_source()
        self.assertEqual(source.lyrics(VIDEO, "de")["language"], "de")
        captions = source.lyrics(VIDEO, "en-orig")
        self.assertEqual(captions["kind"], "captions")
        self.assertEqual(gets[-1], "https://a/en&fmt=json3")
        with self.assertRaises(NotFound):
            source.lyrics(VIDEO, "fr")  # a machine translation: not offered

    def test_only_automatic_captions(self):
        info = {"language": "fa", "subtitles": {}, "automatic_captions": {"fa": subs("fa", "Persian"), "en": subs("en", "English")}}
        tracks = subtitle_tracks(info)
        self.assertEqual([(t["code"], t["auto"]) for t in tracks], [("fa", True)])
        self.assertEqual(default_track(tracks, "fa")["code"], "fa")

    def test_nothing_to_read(self):
        source, _ = subtitles_source(info={"subtitles": {"live_chat": [{"ext": "json"}]}, "automatic_captions": {}})
        with self.assertRaises(NotFound):
            source.lyrics(VIDEO)
        empty, _ = subtitles_source(body={"events": []})
        with self.assertRaises(NotFound):
            empty.lyrics(VIDEO)

    def test_json3_becomes_lines_that_end_when_the_next_begins(self):
        self.assertEqual(parse_json3(JSON3), [
            {"startMs": 1120, "endMs": 5040, "text": "Hey wake up!"},
            {"startMs": 5040, "endMs": 9760, "text": "That's not an empty hook, but a real thing"},
            {"startMs": 9900, "endMs": 9900, "text": "Last"},
        ])
        with self.assertRaises(ValueError):
            parse_json3([])


class ReadInfoTests(unittest.TestCase):
    """Subtitle lists come from the fast YouTube client, or yt-dlp's usual ones if it fails."""

    def run_with(self, fast_fails):
        asked = []

        class FakeYDL:
            def __init__(self, options):
                self.clients = options.get("extractor_args", {}).get("youtube", {}).get("player_client")

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def extract_info(self, url, download):
                asked.append(self.clients)
                if self.clients == FAST_CLIENTS and fast_fails:
                    raise DownloadError("ERROR: [youtube] x: This video is unavailable")
                return {"id": "x", "subtitles": {"en": []}}

        with mock.patch("yt_dlp.YoutubeDL", FakeYDL):
            return read_info("abcdefghijk"), asked

    def test_fast_client_first(self):
        info, asked = self.run_with(fast_fails=False)
        self.assertEqual((info["subtitles"], asked), ({"en": []}, [FAST_CLIENTS]))

    def test_falls_back_when_the_fast_client_fails(self):
        info, asked = self.run_with(fast_fails=True)
        self.assertEqual((info["subtitles"], asked), ({"en": []}, [FAST_CLIENTS, None]))


class ContractTests(unittest.TestCase):
    def test_lyrics_match_the_shared_contract(self):
        source, _ = subtitles_source()
        output = source.lyrics(VIDEO)
        path = CONTRACTS / "lyrics.json"
        if os.environ.get("UPDATE_CONTRACTS"):
            path.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.assertEqual(output, json.loads(path.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
