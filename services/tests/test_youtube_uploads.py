import json
import unittest

from tunewell_source.errors import InvalidRequest, NetworkError, NotFound, SourceError
from tunewell_source.youtube_channel import YouTubeChannels
from tunewell_source.youtube_uploads import Uploads, entry_of

KURZ = "UCsXVk37bltHxD1rDPwtNM8Q"
NOW = 1_800_000_000


def lockup(video_id, title, length="3:34", ago="2 days ago"):
    return {"richItemRenderer": {"content": {"lockupViewModel": {
        "contentId": video_id, "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
        "contentImage": {"thumbnailViewModel": {"overlays": [
            {"thumbnailBottomOverlayViewModel": {"badges": [{"thumbnailBadgeViewModel": {"text": length}}]}},
        ]}},
        "metadata": {"lockupMetadataViewModel": {"title": {"content": title}, "metadata": {"contentMetadataViewModel": {"metadataRows": [
            {"metadataParts": [{"text": {"content": "4M"}, "accessibilityLabel": "4 million views"}, {"text": {"content": "2d ago"}, "accessibilityLabel": ago}]},
        ]}}}},
    }}}}


def more(token):
    return {"continuationItemRenderer": {"continuationEndpoint": {"continuationCommand": {"token": token}}}}


def chip(text, token):
    return {"chipViewModel": {"text": text, "tapCommand": {"innertubeCommand": {"continuationCommand": {"token": token}}}}}


# Shaped like YouTube's Videos tab: the page data, and the web API's answers.
DATA = {
    "metadata": {"channelMetadataRenderer": {
        "externalId": KURZ, "title": "Kurzgesagt – In a Nutshell", "description": "Animation videos explaining things.",
        "avatar": {"thumbnails": [{"url": "https://yt3.example/a=s88", "width": 88}, {"url": "https://yt3.example/a=s900", "width": 900}]},
    }},
    "header": {"pageHeaderRenderer": {"content": {"metadataRows": [{"parts": [{"text": {"content": "@kurzgesagt"}}, {"text": {"content": "25.7M subscribers"}}]}]}}},
    "contents": {"twoColumnBrowseResultsRenderer": {"tabs": [
        {"tabRenderer": {"title": "Home"}},
        {"tabRenderer": {"selected": True, "content": {"richGridRenderer": {
            "header": {"chipBarViewModel": {"chips": [chip("Latest", "latestToken01"), chip("Popular", "popularToken1"), chip("Oldest", "oldestToken01")]}},
            "contents": [
                lockup("PXbVn-f_wuM", "You Will Only Like Half of This Video"),
                lockup("liveNow0001", "Live now", length="LIVE"),
                {"richItemRenderer": {"content": {"videoRenderer": {
                    "videoId": "_y9JuojAIg0", "title": {"runs": [{"text": "First Civilization"}]},
                    "lengthText": {"simpleText": "1:17:31"}, "publishedTimeText": {"simpleText": "Streamed 3 weeks ago"},
                }}}},
                {"richItemRenderer": {"content": {"lockupViewModel": {"contentId": "PLx", "contentType": "LOCKUP_CONTENT_TYPE_PLAYLIST"}}}},
                more("page2Token001"),
            ],
        }}}},
    ]}},
}
HTML = f'<script>ytcfg.set({{"INNERTUBE_CLIENT_VERSION":"2.20261022.01.00"}});</script><script>var ytInitialData = {json.dumps(DATA)};</script>'
ANSWERS = {
    "oldestToken01": {"onResponseReceivedActions": [
        {"reloadContinuationItemsCommand": {"slot": "RELOAD_CONTINUATION_SLOT_HEADER", "continuationItems": [{"chipBarViewModel": {}}]}},
        {"reloadContinuationItemsCommand": {"slot": "RELOAD_CONTINUATION_SLOT_BODY", "continuationItems": [
            lockup("Q2b7oC8bN8s", "How Evolution works", length="11:48", ago="13 years ago"), more("oldestToken02")]}},
    ]},
    "page2Token001": {"onResponseReceivedActions": [
        {"appendContinuationItemsAction": {"continuationItems": [lockup("Wd5DD9AIx2c", "Alcohol is AMAZING", ago="1 month ago")]}},
    ]},
}


class FakeYouTube:
    def __init__(self, html=HTML, error=None):
        self.html = html
        self.error = error
        self.pages = []
        self.posts = []

    def get(self, url):
        self.pages.append(url)
        if self.error:
            raise self.error
        return self.html

    def post(self, url, body):
        self.posts.append((body["context"]["client"]["clientVersion"], body["continuation"]))
        return ANSWERS[body["continuation"]]


def reader(youtube):
    return Uploads(get=youtube.get, post=youtube.post, now=lambda: NOW)


class UploadsTest(unittest.TestCase):
    def test_newest_first_comes_with_the_page_and_continues(self):
        youtube = FakeYouTube()
        page = YouTubeChannels(uploads=reader(youtube)).get(KURZ)
        self.assertEqual(youtube.pages, [f"https://www.youtube.com/channel/{KURZ}/videos"])
        self.assertEqual(youtube.posts, [], "the first page is in the channel page itself")
        self.assertEqual((page["name"], page["artworkUrl"], page["subscribers"]), ("Kurzgesagt – In a Nutshell", "https://yt3.example/a=s900", 25_700_000))
        self.assertEqual([u["sourceId"] for u in page["uploads"]], ["PXbVn-f_wuM", "_y9JuojAIg0"], "live streams and playlists left out")
        self.assertEqual([u["durationMs"] for u in page["uploads"]], [214_000, 4_651_000])
        self.assertEqual(page["uploads"][0]["publishedAt"], (NOW - 2 * 86400) * 1000)
        self.assertEqual(page["uploads"][1]["publishedAt"], (NOW - 21 * 86400) * 1000)
        self.assertEqual(page["uploads"][0]["artistRefs"], [{"name": "Kurzgesagt – In a Nutshell", "id": KURZ}])
        self.assertEqual((page["sort"], page["more"]), ("newest", "page2Token001"))

        rest = YouTubeChannels(uploads=reader(youtube)).more(KURZ, page["name"], page["more"])
        self.assertEqual(([u["title"] for u in rest["uploads"]], rest["more"]), (["Alcohol is AMAZING"], None))

    def test_oldest_or_popular_first_ask_for_that_order(self):
        youtube = FakeYouTube()
        page = YouTubeChannels(uploads=reader(youtube)).get(KURZ, "oldest")
        self.assertEqual(youtube.posts, [("2.20261022.01.00", "oldestToken01")])
        self.assertEqual(([u["title"] for u in page["uploads"]], page["more"]), (["How Evolution works"], "oldestToken02"))
        self.assertEqual(page["uploads"][0]["publishedAt"], (NOW - 13 * 365 * 86400) * 1000)

    def test_a_page_youtube_changed_falls_back_to_ytdlp_for_the_newest(self):
        class Ytdlp:
            def __call__(self, url, limit):
                return {"channel_id": KURZ, "channel": "Kurzgesagt", "entries": [{"id": "PXbVn-f_wuM", "title": "A video"}]}

        channels = YouTubeChannels(Ytdlp(), uploads=reader(FakeYouTube(html="<html>new layout</html>")))
        page = channels.get(KURZ)
        self.assertEqual(([u["sourceId"] for u in page["uploads"]], page["more"]), (["PXbVn-f_wuM"], None))
        with self.assertRaises(SourceError):
            channels.get(KURZ, "popular")

    def test_offline_or_missing_isnt_hidden_by_the_fallback(self):
        for error in (NetworkError("offline"), NotFound("gone")):
            with self.assertRaises(type(error)):
                YouTubeChannels(uploads=reader(FakeYouTube(error=error))).get(KURZ)

    def test_requests_are_checked(self):
        channels = YouTubeChannels(uploads=reader(FakeYouTube()))
        with self.assertRaises(InvalidRequest):
            channels.get(KURZ, "random")
        with self.assertRaises(InvalidRequest):
            channels.more(KURZ, "Kurzgesagt", "bad token!")
        with self.assertRaises(InvalidRequest):
            channels.more("nope", "Kurzgesagt", "page2Token001")

    def test_an_entry_without_an_id_or_title_is_skipped(self):
        self.assertIsNone(entry_of({"lockupViewModel": {"contentId": "short"}}, NOW))
        self.assertIsNone(entry_of({"somethingElse": {}}, NOW))


if __name__ == "__main__":
    unittest.main()
