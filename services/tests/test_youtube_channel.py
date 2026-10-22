import json
import os
import unittest
from pathlib import Path

from tunewell_source.errors import InvalidRequest, NetworkError, NotFound
from tunewell_source.youtube import YouTubeMusicSource
from tunewell_source.youtube_channel import YouTubeChannels, _error, channel_url_from_link

KURZ = "UCsXVk37bltHxD1rDPwtNM8Q"
LEX = "UCSHZKyawb77ixDdsGog4iWA"
CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"

# Shaped like yt-dlp's flat output for a channel's Videos tab and a channel search.
CHANNEL_TAB = {
    "id": KURZ, "title": "Kurzgesagt – In a Nutshell - Videos", "channel": "Kurzgesagt – In a Nutshell", "channel_id": KURZ,
    "channel_follower_count": 25700000, "description": "Animation videos explaining things.",
    "thumbnails": [
        {"id": "0", "url": "https://yt3.example/banner=w1060", "width": 1060, "height": 175},
        {"id": "banner_uncropped", "url": "https://yt3.example/banner=s0"},
        {"id": "7", "url": "https://yt3.example/avatar=s900", "width": 900, "height": 900},
        {"id": "avatar_uncropped", "url": "https://yt3.example/avatar=s0"},
    ],
    "entries": [
        {"id": "_y9JuojAIg0", "title": "We Finally Know More About Humanity's First Civilization", "duration": 1051,
         "timestamp": 1791504000, "thumbnails": [{"url": "https://i.ytimg.com/vi/_y9JuojAIg0/hq720.jpg", "width": 720, "height": 404}]},
        {"id": "liveNow0001", "title": "Live now", "live_status": "is_live"},
        {"id": "ujkD4SxPKOI", "title": "AI Just Crossed the Line", "duration": 1304},
    ],
}
SEARCH_PAGE = {"entries": [
    {"id": LEX, "channel_id": LEX, "title": "Lex Fridman", "channel_follower_count": 5060000,
     "description": "Lex Fridman Podcast and other videos.",
     "thumbnails": [{"url": "//yt3.example/lex=s88", "width": 88, "height": 88}, {"url": "//yt3.example/lex=s176", "width": 176, "height": 176}]},
    {"id": "abcdefghijk", "title": "A video, not a channel"},
    {"id": LEX, "channel_id": LEX, "title": "Lex Fridman"},
]}


class FakeReader:
    def __init__(self, pages=None, error=None):
        self.pages = pages or {}
        self.error = error
        self.urls = []

    def __call__(self, url, limit):
        self.urls.append((url, limit))
        if self.error:
            raise self.error
        for prefix, page in self.pages.items():
            if url.startswith(prefix):
                return page
        return {}


class ChannelTests(unittest.TestCase):
    def test_a_channel_page_has_its_picture_and_latest_uploads_as_playable_tracks(self):
        reader = FakeReader({"https://www.youtube.com/channel/": CHANNEL_TAB})
        page = YouTubeChannels(reader).get(KURZ)
        self.assertEqual(reader.urls, [(f"https://www.youtube.com/channel/{KURZ}/videos", 30)])
        self.assertEqual((page["name"], page["artworkUrl"], page["subscribers"]), ("Kurzgesagt – In a Nutshell", "https://yt3.example/avatar=s0", 25700000))
        self.assertEqual([u["sourceId"] for u in page["uploads"]], ["_y9JuojAIg0", "ujkD4SxPKOI"], "live streams left out")
        first = page["uploads"][0]
        self.assertEqual((first["artist"], first["artistRefs"], first["durationMs"]), ("Kurzgesagt – In a Nutshell", [{"name": "Kurzgesagt – In a Nutshell", "id": KURZ}], 1051000))
        self.assertEqual(first["publishedAt"], 1791504000 * 1000)
        self.assertIsNone(page["uploads"][1]["publishedAt"], "no date known")
        self.assertEqual(page["uploads"][1]["artworkUrl"], "https://i.ytimg.com/vi/ujkD4SxPKOI/hqdefault.jpg")

    def test_channel_search_keeps_channels_only_once_with_https_pictures(self):
        reader = FakeReader({"https://www.youtube.com/results": SEARCH_PAGE})
        found = YouTubeChannels(reader).search("lex fridman podcast")
        self.assertIn("search_query=lex+fridman+podcast&sp=EgIQAg%3D%3D", reader.urls[0][0])
        self.assertEqual(found, [{"id": LEX, "name": "Lex Fridman", "artworkUrl": "https://yt3.example/lex=s176",
                                  "subscribers": 5060000, "description": "Lex Fridman Podcast and other videos."}])

    def test_a_pasted_channel_link_finds_that_channel(self):
        reader = FakeReader({"https://www.youtube.com/@kurzgesagt": CHANNEL_TAB})
        self.assertEqual([c["id"] for c in YouTubeChannels(reader).search("https://www.youtube.com/@kurzgesagt/featured")], [KURZ])
        self.assertEqual(reader.urls[0][0], "https://www.youtube.com/@kurzgesagt/videos")

    def test_channel_links(self):
        self.assertEqual(channel_url_from_link(f"youtube.com/channel/{KURZ}"), f"https://www.youtube.com/channel/{KURZ}")
        self.assertEqual(channel_url_from_link("https://m.youtube.com/c/Vsauce?x=1"), "https://www.youtube.com/c/Vsauce")
        self.assertIsNone(channel_url_from_link("https://www.youtube.com/watch?v=1uYWYWPc9HU"))
        self.assertIsNone(channel_url_from_link("lex fridman"))

    def test_bad_requests_and_errors(self):
        channels = YouTubeChannels(FakeReader())
        with self.assertRaises(InvalidRequest):
            channels.get("not-a-channel")
        with self.assertRaises(InvalidRequest):
            channels.search("  ")
        self.assertIsInstance(_error(Exception("ERROR: [youtube:tab] This channel does not exist.")), NotFound)


class FakeMusicClient:
    def search(self, query, filter=None, limit=20):
        return []


class SearchAllTests(unittest.TestCase):
    def test_channels_are_searched_alongside_and_are_optional(self):
        ok = YouTubeMusicSource(FakeMusicClient(), channels=YouTubeChannels(FakeReader({"https://www.youtube.com/results": SEARCH_PAGE})))
        self.assertEqual([c["name"] for c in ok.search_all("lex")["channels"]], ["Lex Fridman"])
        failing = YouTubeMusicSource(FakeMusicClient(), channels=YouTubeChannels(FakeReader(error=NetworkError("blocked"))))
        self.assertEqual(failing.search_all("lex")["channels"], [], "a failed channel search leaves the rest")
        self.assertEqual(YouTubeMusicSource(FakeMusicClient()).search_all("lex")["channels"], [])

    def test_an_unexpected_failure_of_the_channel_search_leaves_the_rest(self):
        # e.g. a half-loaded yt-dlp: "module 'yt_dlp' has no attribute 'YoutubeDL'"
        broken = YouTubeMusicSource(FakeMusicClient(), channels=YouTubeChannels(FakeReader(error=AttributeError("YoutubeDL"))))
        found = broken.search_all("lex")  # answers instead of failing
        self.assertEqual(found["channels"], [])

    def test_a_pasted_channel_link_finds_only_that_channel(self):
        source = YouTubeMusicSource(FakeMusicClient(), channels=YouTubeChannels(FakeReader({"https://www.youtube.com/channel/": CHANNEL_TAB})))
        found = source.search_all(f"https://www.youtube.com/channel/{KURZ}")
        self.assertEqual(([c["id"] for c in found["channels"]], found["songs"]), ([KURZ], []))


class ContractTests(unittest.TestCase):
    def test_channel_page_matches_the_shared_contract(self):
        output = YouTubeChannels(FakeReader({"https://www.youtube.com/channel/": CHANNEL_TAB})).get(KURZ)
        path = CONTRACTS / "channel_page.json"
        if os.environ.get("UPDATE_CONTRACTS"):
            path.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.assertEqual(output, json.loads(path.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
