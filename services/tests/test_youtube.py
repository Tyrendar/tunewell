"""YouTube adapter tests. A fake client replaces ytmusicapi: no network needed."""

import json
import os
import unittest
import unittest.mock
from pathlib import Path

import requests
from ytmusicapi.exceptions import YTMusicServerError

from tunewell_source.errors import InvalidRequest, NetworkError, NotFound, SourceError  # noqa: F401
from tunewell_source.youtube import (
    VIDEO_LIMIT,
    YouTubeMusicSource,
    clean_video_title,
    largest_thumbnail,
    parse_duration,
    video_id_from_link,
)

# Shapes match ytmusicapi 1.12 song search results (parsers/search.py).
KARMA_POLICE = {
    "category": "Songs",
    "resultType": "song",
    "videoId": "1uYWYWPc9HU",
    "title": "Karma Police",
    "artists": [{"name": "Radiohead", "id": "UCq19-LqvG35A-30oyAiPiqA"}],
    "album": {"name": "OK Computer", "id": "MPREb_abc"},
    "duration": "4:22",
    "duration_seconds": 262,
    "isExplicit": False,
    "isAvailable": True,
    "thumbnails": [
        {"url": "https://lh3.example/small=w60-h60", "width": 60, "height": 60},
        {"url": "https://lh3.example/large=w120-h120", "width": 120, "height": 120},
    ],
}


class FakeClient:
    def __init__(self, search_result=None, watch=None, error=None, videos=None, video_error=None,
                 artists=None, artist=None, playlist=None, album=None, playlist_error=None, explore=None,
                 albums=None, playlists=None, failing_kinds=()):
        self.search_result = search_result or []
        self.videos = videos or []
        self.artists = artists or []
        self.artist = artist
        self.playlist = playlist
        self.album = album
        self.playlist_error = playlist_error
        self.explore = explore
        self.albums = albums or []
        self.playlists = playlists or []
        self.failing_kinds = set(failing_kinds)
        self.watch = watch
        self.error = error
        self.video_error = video_error
        self.calls = []

    def search(self, query, filter=None, limit=20):
        self.calls.append(("search", query, filter, limit))
        if self.error:
            raise self.error
        if filter == "videos":
            if self.video_error:
                raise self.video_error
            return self.videos
        if filter in self.failing_kinds:
            raise requests.ConnectionError(f"{filter} search failed")
        if filter == "artists":
            return self.artists
        if filter == "albums":
            return self.albums
        if filter == "playlists":
            return self.playlists
        return self.search_result

    def get_artist(self, channelId):
        self.calls.append(("get_artist", channelId))
        if self.error:
            raise self.error
        return self.artist

    def get_playlist(self, playlistId, limit=100):
        self.calls.append(("get_playlist", playlistId, limit))
        if self.playlist_error:
            raise self.playlist_error
        return self.playlist

    def get_album(self, browseId):
        self.calls.append(("get_album", browseId))
        return self.album

    def get_explore(self):
        self.calls.append(("get_explore",))
        if self.error:
            raise self.error
        return self.explore

    def get_watch_playlist(self, videoId=None, limit=25, radio=False):
        self.calls.append(("get_watch_playlist", videoId, limit) + (("radio",) if radio else ()))
        if self.error:
            raise self.error
        return self.watch


CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
CONTRACT = CONTRACTS / "search_result.json"

RADIOHEAD = "UCq19-LqvG35A-30oyAiPiqA"
THOM = "UCtHomYorkeThomYorke0001"


def song_item(video_id, title, artists, album="OK Computer"):
    """A song as in an artist's top songs / a playlist / a search (ytmusicapi shapes)."""
    return {
        "videoId": video_id, "title": title, "artists": [{"name": n, "id": i} for n, i in artists],
        "album": {"name": album, "id": "MPREb_okc"} if album else None, "duration": "4:00", "duration_seconds": 240,
        "isAvailable": True, "thumbnails": [{"url": f"https://lh3.example/{video_id}=w120-h120", "width": 120, "height": 120}],
    }


ARTIST_PAGE = {
    "name": "Radiohead", "channelId": RADIOHEAD, "description": "English rock band formed in 1985.",
    "thumbnails": [{"url": "https://lh3.example/rh=w540-h225", "width": 540, "height": 225}],
    "songs": {"browseId": "VLOLAK5uy_top", "results": [song_item("kpkpkpkpkp1", "Karma Police", [("Radiohead", RADIOHEAD)])]},
    "albums": {"results": [
        {"title": "OK Computer", "type": "Album", "year": "1997", "browseId": "MPREb_okcomputer", "thumbnails": [{"url": "https://lh3.example/okc=w226-h226", "width": 226, "height": 226}]},
        {"title": "Not an album", "browseId": "UCwrongKind"},  # skipped: not an album id
    ]},
    "singles": {"results": [{"title": "Lift", "year": "2017", "browseId": "MPREb_lift", "thumbnails": []}]},
    "related": {"results": [
        {"title": "Thom Yorke", "browseId": THOM, "subscribers": "1M", "thumbnails": [{"url": "https://lh3.example/thom=w226-h226", "width": 226, "height": 226}]},
    ]},
}


class ArtistTests(unittest.TestCase):
    def full_client(self, **overrides):
        options = dict(
            artist=ARTIST_PAGE,
            playlist={"tracks": [
                song_item("kpkpkpkpkp1", "Karma Police", [("Radiohead", RADIOHEAD)]),
                song_item("crcrcrcrcr1", "Creep", [("Radiohead", RADIOHEAD)], album="Pablo Honey"),
            ]},
            search_result=[  # the "appears on" search for the artist's name
                song_item("kpkpkpkpkp1", "Karma Police", [("Radiohead", RADIOHEAD)]),  # their own song: not "appears on"
                song_item("collab00001", "Daydreaming Remix", [("Someone Else", "UCsomeoneElseSomeone0001"), ("Radiohead", RADIOHEAD)], album=None),
                song_item("namesake001", "Other", [("Radiohead Tribute", "UCtributeTributeTribut01")], album=None),
            ],
        )
        options.update(overrides)
        return FakeClient(**options)

    def test_artist_page_has_every_section(self):
        page = YouTubeMusicSource(self.full_client()).get_artist(RADIOHEAD)
        self.assertEqual((page["id"], page["name"], page["description"]), (RADIOHEAD, "Radiohead", "English rock band formed in 1985."))
        self.assertEqual(page["artworkUrl"], "https://lh3.example/rh=w540-h225")
        self.assertEqual([t["title"] for t in page["popular"]], ["Karma Police", "Creep"], "full list from the top-songs playlist")
        self.assertEqual(page["popular"][0]["artistRefs"], [{"name": "Radiohead", "id": RADIOHEAD}])
        self.assertEqual(page["albums"], [{"id": "MPREb_okcomputer", "title": "OK Computer", "kind": "Album", "year": "1997", "artworkUrl": "https://lh3.example/okc=w226-h226"}])
        self.assertEqual(page["singles"], [{"id": "MPREb_lift", "title": "Lift", "kind": "Single", "year": "2017", "artworkUrl": None}])
        self.assertEqual([t["sourceId"] for t in page["appearsOn"]], ["collab00001"], "credited, but not first")
        self.assertEqual(page["related"], [{"id": THOM, "name": "Thom Yorke", "artworkUrl": "https://lh3.example/thom=w226-h226"}])

    def flaky(self, *failures):
        """A client whose artist page fails like this first (each in turn), then answers."""
        client = self.full_client()
        answer, queue = client.get_artist, list(failures)

        def get_artist(channelId):
            if queue:
                client.calls.append(("get_artist", channelId))
                raise queue.pop(0)
            return answer(channelId)

        client.get_artist = get_artist
        return client

    def other_header(self, header, sections):
        """A client whose artist page has a header ytmusicapi doesn't read (it raises), and
        whose page, read directly, has that header and these sections."""
        client = self.flaky(KeyError("musicImmersiveHeaderRenderer"))

        class Parser:
            def parse_channel_contents(self, results):
                return sections

        client.parser = Parser()
        client._send_request = lambda endpoint, body: {
            "header": header,
            "contents": {"singleColumnBrowseResultsRenderer": {"tabs": [{"tabRenderer": {"content": {"sectionListRenderer": {"contents": [{}]}}}}]}},
        }
        return client

    def test_an_artist_page_with_a_header_ytmusicapi_doesnt_know_is_still_an_artist_page(self):
        header = {"musicVisualHeaderRenderer": {
            "title": {"runs": [{"text": "Radiohead"}]},
            "foregroundThumbnail": {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [{"url": "https://lh3.example/rh=w540-h225", "width": 540, "height": 225}]}}},
        }}
        sections = {"albums": ARTIST_PAGE["albums"], "singles": ARTIST_PAGE["singles"], "related": ARTIST_PAGE["related"]}
        page = YouTubeMusicSource(self.other_header(header, sections)).get_artist(RADIOHEAD)
        self.assertEqual((page["name"], page["artworkUrl"]), ("Radiohead", "https://lh3.example/rh=w540-h225"))
        self.assertEqual([a["title"] for a in page["albums"]], ["OK Computer"])
        self.assertEqual([r["name"] for r in page["related"]], ["Thom Yorke"])

    def test_a_channel_that_isnt_a_music_artist_is_not_found(self):
        # A podcast's or video essayist's channel: no songs, albums or singles on its page.
        header = {"musicHeaderRenderer": {"title": {"runs": [{"text": "Kurzgesagt"}]}}}
        client = self.other_header(header, {"videos": {"results": [{"videoId": "x"}]}})
        with self.assertRaisesRegex(NotFound, "isn't a music artist"):
            YouTubeMusicSource(client).get_artist(RADIOHEAD)
        self.assertEqual([c for c in client.calls if c[0] == "get_artist"], [("get_artist", RADIOHEAD)], "not asked again")

    def test_a_hiccup_is_tried_again_and_never_called_not_an_artist(self):
        dropped = requests.exceptions.ChunkedEncodingError("Connection broken")
        page = YouTubeMusicSource(self.flaky(dropped)).get_artist(RADIOHEAD)
        self.assertEqual(page["name"], "Radiohead")
        page = YouTubeMusicSource(self.flaky(KeyError("contents"))).get_artist(RADIOHEAD)
        self.assertEqual(page["name"], "Radiohead")
        with self.assertRaises(NetworkError):
            YouTubeMusicSource(self.flaky(dropped, dropped)).get_artist(RADIOHEAD)
        with self.assertRaises(SourceError) as failed:
            YouTubeMusicSource(self.flaky(KeyError("contents"), TypeError("x"))).get_artist(RADIOHEAD)
        self.assertNotIsInstance(failed.exception, NotFound)

    def test_a_failing_extra_still_gives_a_page(self):
        client = self.full_client(playlist_error=requests.ConnectionError(), search_result=None)
        page = YouTubeMusicSource(client).get_artist(RADIOHEAD)
        self.assertEqual([t["title"] for t in page["popular"]], ["Karma Police"], "the page's own top songs")
        self.assertEqual(page["appearsOn"], [])

    def test_appears_on_matches_by_name_when_ids_are_missing(self):
        client = self.full_client(search_result=[song_item("collab00002", "Feat", [("Someone", None), ("Radiohead", None)], album=None)])
        page = YouTubeMusicSource(client).get_artist(RADIOHEAD)
        self.assertEqual([t["sourceId"] for t in page["appearsOn"]], ["collab00002"])

    def test_find_artist_prefers_the_exact_name(self):
        artists = [
            {"resultType": "artist", "artist": "Radiohead Tribute", "browseId": "UCtributeTributeTribut01", "thumbnails": []},
            {"resultType": "artist", "artist": "Radiohead", "browseId": RADIOHEAD, "thumbnails": []},
        ]
        source = YouTubeMusicSource(FakeClient(artists=artists))
        self.assertEqual(source.find_artist("radiohead")["id"], RADIOHEAD)
        self.assertEqual(source.find_artist("Radiohead Trib")["id"], "UCtributeTributeTribut01", "else the first")
        with self.assertRaises(NotFound):
            YouTubeMusicSource(FakeClient(artists=[])).find_artist("Nobody At All")

    def test_album_tracks_get_the_album_cover_and_title(self):
        album = {
            "title": "OK Computer", "type": "Album", "year": "1997", "artists": [{"name": "Radiohead", "id": RADIOHEAD}],
            "thumbnails": [{"url": "https://lh3.example/okc=w544-h544", "width": 544, "height": 544}],
            "tracks": [
                dict(song_item("airbag00001", "Airbag", [("Radiohead", RADIOHEAD)], album=None), thumbnails=None),
                dict(song_item("gone0000001", "Unavailable", [("Radiohead", RADIOHEAD)]), isAvailable=False),
            ],
        }
        result = YouTubeMusicSource(FakeClient(album=album)).get_album("MPREb_okcomputer")
        self.assertEqual((result["title"], result["kind"], result["year"]), ("OK Computer", "Album", "1997"))
        self.assertEqual(result["artistRefs"], [{"name": "Radiohead", "id": RADIOHEAD}])
        [track] = result["tracks"]
        self.assertEqual((track["title"], track["album"], track["artworkUrl"]), ("Airbag", "OK Computer", "https://lh3.example/okc=w544-h544"))

    def test_bad_ids_are_refused_before_asking_youtube(self):
        client = FakeClient()
        source = YouTubeMusicSource(client)
        for call, bad in [(source.get_artist, "not-an-id"), (source.get_album, "UC-is-not-an-album"), (source.find_artist, "  ")]:
            with self.subTest(bad=bad), self.assertRaises(InvalidRequest):
                call(bad)
        self.assertEqual(client.calls, [])


def video(video_id, title, channel, seconds=200):
    """A ytmusicapi video search result (filter="videos")."""
    return {
        "category": "Videos", "resultType": "video", "videoId": video_id, "title": title,
        "artists": [{"name": channel, "id": "UC1"}], "views": "1M", "duration": "3:20", "duration_seconds": seconds,
        "thumbnails": [{"url": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg", "width": 480, "height": 360}],
    }


class VideoTests(unittest.TestCase):
    """Music that exists on YouTube only as a video (not a catalogued song) is found too."""

    def test_a_song_that_only_exists_as_a_video_is_found(self):
        source = YouTubeMusicSource(FakeClient([], videos=[video("Qr0S4EZkRMM", "Artist X - Rare Song (Official Video)", "Artist X")]))
        [track] = source.search("rare song")
        self.assertEqual((track["sourceId"], track["title"], track["artist"], track["album"]), ("Qr0S4EZkRMM", "Rare Song", "Artist X", None))
        self.assertEqual(track["durationMs"], 200_000)

    def test_official_videos_of_listed_songs_are_not_repeated(self):
        source = YouTubeMusicSource(FakeClient([KARMA_POLICE], videos=[
            video("vidKarmaPol", "Radiohead - Karma Police (Official Music Video)", "RadioheadVEVO"),
            video("1uYWYWPc9HU", "Karma Police", "Radiohead"),  # same id as the song
            video("liveKarmaPo", "Karma Police (Live at Glastonbury)", "Radiohead"),
        ]))
        titles = [(t["sourceId"], t["title"]) for t in source.search("karma police")]
        self.assertEqual(titles, [("1uYWYWPc9HU", "Karma Police"), ("liveKarmaPo", "Karma Police (Live at Glastonbury)")])

    def test_a_video_matching_the_search_ranks_above_songs_that_dont(self):
        unrelated = dict(KARMA_POLICE, videoId="unrelated01", title="Something Else", artists=[{"name": "Someone"}])
        source = YouTubeMusicSource(FakeClient([unrelated, KARMA_POLICE], videos=[video("rareSong001", "Rare Song", "Artist X")]))
        order = [t["sourceId"] for t in source.search("rare song artist x")]
        self.assertEqual(order[0], "rareSong001")
        # Ties keep YouTube's order, songs first.
        order = [t["sourceId"] for t in source.search("radiohead")]
        self.assertEqual(order[0], "1uYWYWPc9HU")

    def test_if_the_video_search_fails_songs_still_answer(self):
        source = YouTubeMusicSource(FakeClient([KARMA_POLICE], video_error=requests.ConnectionError()))
        self.assertEqual([t["sourceId"] for t in source.search("karma")], ["1uYWYWPc9HU"])

    def test_video_titles_lose_their_clutter_but_keep_versions(self):
        cases = [
            ("Radiohead - Karma Police (Official Video)", ["Radiohead"], "Karma Police"),
            ("Song Name [Lyric Video]", ["X"], "Song Name"),
            ("Song Name (Lyrics) (HD)", ["X"], "Song Name"),
            ("Song Name (Live at Wembley)", ["X"], "Song Name (Live at Wembley)"),
            ("Song Name (Acoustic) [Official Audio]", ["X"], "Song Name (Acoustic)"),
            ("(Official Video)", ["X"], "(Official Video)"),  # never empty
            ("گل گندم - شجریان (Official Video)", ["گل گندم"], "شجریان"),
        ]
        for title, artists, expected in cases:
            with self.subTest(title=title):
                self.assertEqual(clean_video_title(title, artists), expected)


class LinkTests(unittest.TestCase):
    """A pasted YouTube link finds exactly that video."""

    def test_recognizes_youtube_links(self):
        for link in [
            "https://www.youtube.com/watch?v=Qr0S4EZkRMM",
            "https://youtube.com/watch?feature=share&v=Qr0S4EZkRMM&t=42",
            "https://music.youtube.com/watch?v=Qr0S4EZkRMM&list=RDAMVM",
            "https://youtu.be/Qr0S4EZkRMM?si=abc",
            "https://m.youtube.com/watch?v=Qr0S4EZkRMM",
            "youtube.com/shorts/Qr0S4EZkRMM",
            "  https://www.youtube.com/live/Qr0S4EZkRMM  ",
        ]:
            with self.subTest(link=link):
                self.assertEqual(video_id_from_link(link), "Qr0S4EZkRMM")
        for words in ["Qr0S4EZkRMM", "radiohead karma police", "https://example.com/watch?v=Qr0S4EZkRMM", "youtube.com/watch?v=short"]:
            with self.subTest(words=words):
                self.assertIsNone(video_id_from_link(words))

    def test_searching_a_link_looks_up_that_video_only(self):
        item = watch_track("Qr0S4EZkRMM", "Artist X - Rare Song (Official Video)", artists=[{"name": "Artist X"}])
        item["videoType"] = "MUSIC_VIDEO_TYPE_UGC"
        client = FakeClient(watch=watch(item))
        [track] = YouTubeMusicSource(client).search("https://youtu.be/Qr0S4EZkRMM")
        self.assertEqual((track["sourceId"], track["title"]), ("Qr0S4EZkRMM", "Rare Song"))
        self.assertEqual(client.calls, [("get_watch_playlist", "Qr0S4EZkRMM", 1)], "no word search")

    def test_a_link_to_a_catalogued_song_keeps_its_title(self):
        item = watch_track("rU9wbh7xWhY", "Lucky")
        item["videoType"] = "MUSIC_VIDEO_TYPE_ATV"
        [track] = YouTubeMusicSource(FakeClient(watch=watch(item))).search("https://music.youtube.com/watch?v=rU9wbh7xWhY")
        self.assertEqual(track["title"], "Lucky")


EXPLORE = {
    "new_releases": [
        {"title": "New Album", "type": "Album", "browseId": "MPREb_newalbum", "artists": [{"name": "Radiohead", "id": RADIOHEAD}], "thumbnails": []},
        {"title": "New Single", "type": "Single", "browseId": "MPREb_newsingle", "artists": [{"name": "Someone", "id": None}], "thumbnails": []},
    ],
    "trending": {"playlist": "VLOLA_trend", "items": [song_item("trendtrend1", "Trending Song", [("Someone", None)], album=None)]},
    "top_songs": {"playlist": "VLPL_top", "items": [song_item("toptoptopt1", "Top Song", [("Big Star", "UCbigStarBigStarBigStar1")], album=None)]},
}


SEARCH_ARTISTS = [{"category": "Artists", "resultType": "artist", "artist": "Radiohead", "browseId": RADIOHEAD, "thumbnails": []}]
SEARCH_ALBUMS = [{"category": "Albums", "resultType": "album", "title": "OK Computer", "type": "Album", "year": "1997",
                  "browseId": "MPREb_okcomputer", "artists": [{"name": "Radiohead", "id": RADIOHEAD}], "thumbnails": []}]
SEARCH_PLAYLISTS = [
    {"category": "Community playlists", "resultType": "playlist", "title": "Hip Hop Classics", "author": "DJ Someone",
     "itemCount": 120, "browseId": "VLPLhiphopClassicsHipHop01", "thumbnails": [{"url": "https://i.ytimg.com/pl.jpg", "width": 480, "height": 360}]},
    {"category": "Featured playlists", "resultType": "playlist", "title": "Broken", "browseId": "UCnotAPlaylist", "thumbnails": []},
]
PLAYLIST_PAGE = {
    "id": "PLhiphopClassicsHipHop01", "title": "Hip Hop Classics", "author": {"name": "DJ Someone", "id": "UCdj"},
    "description": "The essentials.", "trackCount": 120,
    "thumbnails": [{"url": "https://i.ytimg.com/pl.jpg", "width": 480, "height": 360}],
    "tracks": [song_item("hhhhhhhhhh1", "Juicy", [("The Notorious B.I.G.", None)], album=None),
               dict(song_item("gonegonego1", "Removed", [("X", None)], album=None), videoId=None)],
}


class SearchAllTests(unittest.TestCase):
    def client(self, **extra):
        return FakeClient([KARMA_POLICE], artists=SEARCH_ARTISTS, albums=SEARCH_ALBUMS, playlists=SEARCH_PLAYLISTS, **extra)

    def test_finds_songs_artists_albums_and_playlists(self):
        found = YouTubeMusicSource(self.client()).search_all("radiohead")
        self.assertEqual([t["title"] for t in found["songs"]], ["Karma Police"])
        self.assertEqual(found["artists"], [{"id": RADIOHEAD, "name": "Radiohead", "artworkUrl": None}])
        self.assertEqual((found["albums"][0]["title"], found["albums"][0]["year"], found["albums"][0]["artistRefs"][0]["name"]), ("OK Computer", "1997", "Radiohead"))
        self.assertEqual(found["playlists"], [{"id": "PLhiphopClassicsHipHop01", "title": "Hip Hop Classics", "author": "DJ Someone", "trackCount": 120, "artworkUrl": "https://i.ytimg.com/pl.jpg"}])

    def test_a_failing_extra_kind_leaves_the_rest(self):
        found = YouTubeMusicSource(self.client(failing_kinds=["playlists", "albums"])).search_all("radiohead")
        self.assertEqual((len(found["songs"]), len(found["artists"]), found["albums"], found["playlists"]), (1, 1, [], []))

    def test_songs_failing_is_the_search_failing(self):
        with self.assertRaises(NetworkError):
            YouTubeMusicSource(self.client(failing_kinds=["songs"])).search_all("radiohead")
        with self.assertRaises(InvalidRequest):
            YouTubeMusicSource(self.client()).search_all("   ")

    def test_a_pasted_video_link_finds_only_that_video(self):
        item = watch_track("Qr0S4EZkRMM", "Rare Song")
        found = YouTubeMusicSource(self.client(watch=watch(item))).search_all("https://youtu.be/Qr0S4EZkRMM")
        self.assertEqual(([t["sourceId"] for t in found["songs"]], found["artists"], found["playlists"]), (["Qr0S4EZkRMM"], [], []))

    def test_a_pasted_playlist_link_finds_that_playlist(self):
        client = self.client(playlist=PLAYLIST_PAGE)
        found = YouTubeMusicSource(client).search_all("https://www.youtube.com/playlist?list=PLhiphopClassicsHipHop01")
        self.assertEqual(found["playlists"], [{"id": "PLhiphopClassicsHipHop01", "title": "Hip Hop Classics", "author": "DJ Someone", "trackCount": 120, "artworkUrl": "https://i.ytimg.com/pl.jpg"}])
        self.assertEqual(found["songs"], [])
        self.assertIn(("get_playlist", "PLhiphopClassicsHipHop01", 1), client.calls)


class PlaylistPreviewTests(unittest.TestCase):
    def test_browses_a_playlist_without_importing_it(self):
        client = FakeClient(playlist=PLAYLIST_PAGE)
        p = YouTubeMusicSource(client).get_playlist("VLPLhiphopClassicsHipHop01")  # YouTube Music's "VL" prefix
        self.assertEqual((p["id"], p["title"], p["author"], p["description"], p["trackCount"]), ("PLhiphopClassicsHipHop01", "Hip Hop Classics", "DJ Someone", "The essentials.", 120))
        self.assertEqual([t["title"] for t in p["tracks"]], ["Juicy"], "entries without a video are left out")
        self.assertTrue(p["truncated"], "120 songs, preview holds fewer")
        self.assertEqual(client.calls, [("get_playlist", "PLhiphopClassicsHipHop01", 200)])

    def test_bad_ids_are_refused(self):
        for bad in ["", "short", "../../etc"]:
            with self.subTest(bad=bad), self.assertRaises(InvalidRequest):
                YouTubeMusicSource(FakeClient()).get_playlist(bad)

    def test_songs_listed_without_videos_are_read_from_the_youtube_page(self):
        # YouTube Music sometimes lists a playlist's songs with no video id ("unavailable").
        page = dict(PLAYLIST_PAGE, trackCount=3, tracks=[
            {"videoId": None, "title": "Just", "artists": [{"name": "Radiohead", "id": None}], "isAvailable": False},
            {"videoId": None, "title": "Creep", "artists": [{"name": "Radiohead", "id": None}], "isAvailable": False},
        ])
        entries = [
            {"id": "aaaaaaaaaaa", "title": "Just", "channel": "Radiohead - Topic", "channel_id": "UCrh", "duration": 235},
            {"id": "bbbbbbbbbbb", "title": "[Deleted video]"},
            {"id": "ccccccccccc", "title": "Creep", "channel": "Radiohead - Topic", "channel_id": "UCrh", "duration": 238},
        ]
        with unittest.mock.patch("tunewell_source.youtube_playlist._read_with_ytdlp", return_value={"entries": iter(entries)}):
            p = YouTubeMusicSource(FakeClient(playlist=page)).get_playlist("PLhiphopClassicsHipHop01")
        self.assertEqual([(t["sourceId"], t["title"], t["artist"]) for t in p["tracks"]], [
            ("aaaaaaaaaaa", "Just", "Radiohead"),
            ("ccccccccccc", "Creep", "Radiohead"),
        ])
        self.assertTrue(p["truncated"], "3 songs, 2 playable")

        with unittest.mock.patch("tunewell_source.youtube_playlist._read_with_ytdlp", side_effect=RuntimeError("offline")):
            p = YouTubeMusicSource(FakeClient(playlist=page)).get_playlist("PLhiphopClassicsHipHop01")
        self.assertEqual(p["tracks"], [], "a failed fallback is just an empty preview, as before")


class DiscoveryTests(unittest.TestCase):
    def test_similar_songs_are_the_radio_without_the_song_itself(self):
        radio = watch(watch_track("rU9wbh7xWhY", "Lucky"), watch_track("9RfVp-GhKfs", "Creep"), watch_track("9RfVp-GhKfs", "Creep"))
        client = FakeClient(watch=radio)
        similar = YouTubeMusicSource(client).similar_tracks("rU9wbh7xWhY")
        self.assertEqual([t["title"] for t in similar], ["Creep"], "seed removed, repeats removed")
        self.assertEqual(client.calls, [("get_watch_playlist", "rU9wbh7xWhY", 25, "radio")])
        with self.assertRaises(InvalidRequest):
            YouTubeMusicSource(FakeClient()).similar_tracks("not-an-id")

    def test_a_radio_with_only_the_song_itself_falls_back_to_its_youtube_mix(self):
        client = FakeClient(watch=watch(watch_track("rU9wbh7xWhY", "Lucky")))
        mix = {"entries": iter([
            {"id": "rU9wbh7xWhY", "title": "Lucky", "channel": "Radiohead - Topic"},
            {"id": "9RfVp-GhKfs", "title": "Creep", "channel": "Radiohead - Topic"},
            {"id": "bbbbbbbbbbb", "title": "[Private video]"},
            {"id": "ccccccccccc", "title": "Yellow", "channel": "Coldplay - Topic"},
        ])}
        with unittest.mock.patch("tunewell_source.youtube._read_mix", return_value=mix) as read:
            similar = YouTubeMusicSource(client).similar_tracks("rU9wbh7xWhY")
        read.assert_called_once_with("rU9wbh7xWhY")
        self.assertEqual([(t["title"], t["artist"]) for t in similar], [("Creep", "Radiohead"), ("Yellow", "Coldplay")])

        with unittest.mock.patch("tunewell_source.youtube._read_mix", side_effect=RuntimeError("offline")):
            self.assertEqual(YouTubeMusicSource(client).similar_tracks("rU9wbh7xWhY"), [], "no Mix either: nothing, as before")

    def test_discover_has_new_releases_with_artists_trending_and_top_songs(self):
        feed = YouTubeMusicSource(FakeClient(explore=EXPLORE)).discover()
        self.assertEqual([(r["title"], r["kind"]) for r in feed["newReleases"]], [("New Album", "Album"), ("New Single", "Single")])
        self.assertEqual(feed["newReleases"][0]["artistRefs"], [{"name": "Radiohead", "id": RADIOHEAD}])
        self.assertEqual([t["title"] for t in feed["trending"]], ["Trending Song"])
        self.assertEqual([t["title"] for t in feed["topSongs"]], ["Top Song"])

    def test_a_partly_empty_explore_page_is_fine(self):
        feed = YouTubeMusicSource(FakeClient(explore={"new_releases": []})).discover()
        self.assertEqual(feed, {"newReleases": [], "trending": [], "topSongs": []})


class ContractTests(unittest.TestCase):
    """The search output the Rust side and the UI read (contracts/search_result.json).

    Rust and the UI tests parse the same file, so a renamed or retyped field fails on
    whichever side wasn't updated. After an intended change: UPDATE_CONTRACTS=1.
    """

    def check(self, name, output):
        path = CONTRACTS / name
        if os.environ.get("UPDATE_CONTRACTS"):
            path.parent.mkdir(exist_ok=True)
            path.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.assertEqual(output, json.loads(path.read_text(encoding="utf-8")))

    def test_search_output_matches_the_shared_contract(self):
        self.check("search_result.json", YouTubeMusicSource(FakeClient([KARMA_POLICE])).search("Radiohead"))

    def test_artist_page_matches_the_shared_contract(self):
        self.check("artist_page.json", YouTubeMusicSource(ArtistTests().full_client()).get_artist(RADIOHEAD))

    def test_search_all_matches_the_shared_contract(self):
        source = YouTubeMusicSource(FakeClient([KARMA_POLICE], artists=SEARCH_ARTISTS, albums=SEARCH_ALBUMS, playlists=SEARCH_PLAYLISTS))
        self.check("search_all.json", source.search_all("radiohead"))

    def test_playlist_preview_matches_the_shared_contract(self):
        self.check("playlist_preview.json", YouTubeMusicSource(FakeClient(playlist=PLAYLIST_PAGE)).get_playlist("PLhiphopClassicsHipHop01"))

    def test_discover_matches_the_shared_contract(self):
        self.check("discover.json", YouTubeMusicSource(FakeClient(explore=EXPLORE)).discover())

    def test_album_matches_the_shared_contract(self):
        album = {"title": "OK Computer", "type": "Album", "year": "1997", "artists": [{"name": "Radiohead", "id": RADIOHEAD}],
                 "thumbnails": [], "tracks": [song_item("airbag00001", "Airbag", [("Radiohead", RADIOHEAD)])]}
        self.check("album.json", YouTubeMusicSource(FakeClient(album=album)).get_album("MPREb_okcomputer"))


class SearchTests(unittest.TestCase):
    def test_normalizes_a_song(self):
        source = YouTubeMusicSource(FakeClient([KARMA_POLICE]))
        self.assertEqual(
            source.search("Radiohead"),
            [
                {
                    "source": "youtube",
                    "sourceId": "1uYWYWPc9HU",
                    "title": "Karma Police",
                    "artist": "Radiohead",
                    "artistRefs": [{"name": "Radiohead", "id": "UCq19-LqvG35A-30oyAiPiqA"}],
                    "album": "OK Computer",
                    "durationMs": 262_000,
                    "artworkUrl": "https://lh3.example/large=w120-h120",
                    "sourceUrl": "https://music.youtube.com/watch?v=1uYWYWPc9HU",
                }
            ],
        )

    def test_asks_for_songs_with_trimmed_query(self):
        client = FakeClient([])
        YouTubeMusicSource(client).search("  Radiohead ", limit=5)
        self.assertEqual(sorted(client.calls), [("search", "Radiohead", "songs", 5), ("search", "Radiohead", "videos", VIDEO_LIMIT)])

    def test_joins_multiple_artists_and_strips_topic_suffix(self):
        item = dict(KARMA_POLICE, artists=[{"name": "Daft Punk - Topic"}, {"name": "Pharrell Williams"}])
        [track] = YouTubeMusicSource(FakeClient([item])).search("x")
        self.assertEqual(track["artist"], "Daft Punk, Pharrell Williams")

    def test_missing_optional_fields_become_none(self):
        item = {"videoId": "abcdefghijk", "title": "Bare", "album": None}
        [track] = YouTubeMusicSource(FakeClient([item])).search("x")
        self.assertEqual(
            (track["artist"], track["album"], track["durationMs"], track["artworkUrl"]),
            (None, None, None, None),
        )

    def test_falls_back_to_duration_text(self):
        item = dict(KARMA_POLICE, duration_seconds=None, duration="1:02:03")
        [track] = YouTubeMusicSource(FakeClient([item])).search("x")
        self.assertEqual(track["durationMs"], 3_723_000)

    def test_skips_unplayable_and_malformed_results(self):
        results = [
            dict(KARMA_POLICE, isAvailable=False),  # greyed out on YouTube Music
            dict(KARMA_POLICE, videoId=None),
            dict(KARMA_POLICE, title="  "),
            "not a dict",
            dict(KARMA_POLICE, videoId="zzzzzzzzzzz", title="Kept"),
        ]
        tracks = YouTubeMusicSource(FakeClient(results)).search("x")
        self.assertEqual([t["title"] for t in tracks], ["Kept"])

    def test_respects_limit_even_if_library_returns_more(self):
        results = [dict(KARMA_POLICE, videoId=f"id{i:09d}") for i in range(30)]
        self.assertEqual(len(YouTubeMusicSource(FakeClient(results)).search("x", limit=7)), 7)

    def test_rejects_bad_input_without_calling_youtube(self):
        client = FakeClient([])
        source = YouTubeMusicSource(client)
        for query in ["", "   ", "x" * 201, None]:
            with self.assertRaises(InvalidRequest):
                source.search(query)
        for limit in [0, 51, "5"]:
            with self.assertRaises(InvalidRequest):
                source.search("ok", limit=limit)
        self.assertEqual(client.calls, [])

    def test_unicode_titles_survive(self):
        item = dict(KARMA_POLICE, title="Ágætis byrjun", artists=[{"name": "Sigur Rós"}])
        [track] = YouTubeMusicSource(FakeClient([item])).search("x")
        self.assertEqual((track["title"], track["artist"]), ("Ágætis byrjun", "Sigur Rós"))


class ErrorMappingTests(unittest.TestCase):
    def assert_maps(self, error, expected):
        with self.assertRaises(expected):
            YouTubeMusicSource(FakeClient(error=error)).search("x")

    def test_offline_is_network_error(self):
        self.assert_maps(requests.ConnectionError("no route"), NetworkError)

    def test_timeout_is_network_error(self):
        self.assert_maps(requests.ReadTimeout("slow"), NetworkError)

    def test_http_error_is_source_error(self):
        self.assert_maps(YTMusicServerError("Server returned HTTP 400"), SourceError)

    def test_non_json_response_is_source_error(self):
        # Seen in practice: a proxy/captive portal returns HTML instead of JSON.
        self.assert_maps(json.JSONDecodeError("Expecting value", "<html>", 0), SourceError)

    def test_format_change_is_source_error(self):
        self.assert_maps(KeyError("contents"), SourceError)


def watch_track(video_id, title, **extra):
    """Shape of ytmusicapi 1.12 parse_watch_track output."""
    return {
        "videoId": video_id,
        "title": title,
        "length": "4:23",
        "thumbnail": [
            {"url": "https://lh3.example/w60", "width": 60, "height": 60},
            {"url": "https://lh3.example/w544", "width": 544, "height": 544},
        ],
        "likeStatus": None,
        "videoType": "MUSIC_VIDEO_TYPE_ATV",
        "artists": [{"name": "Radiohead", "id": "UCq19"}],
        "album": {"name": "OK Computer", "id": "MPREb_abc"},
        "year": "1997",
        **extra,
    }


def watch(*tracks):
    return {"tracks": list(tracks), "playlistId": "RDAMVMrU9wbh7xWhY", "lyrics": None, "related": None}


class GetTrackTests(unittest.TestCase):
    def test_normalizes_watch_track_including_album(self):
        client = FakeClient(watch=watch(watch_track("rU9wbh7xWhY", "Lucky"), watch_track("9RfVp-GhKfs", "Creep")))
        track = YouTubeMusicSource(client).get_track("rU9wbh7xWhY")
        self.assertEqual(
            track,
            {
                "source": "youtube",
                "sourceId": "rU9wbh7xWhY",
                "title": "Lucky",
                "artist": "Radiohead",
                "artistRefs": [{"name": "Radiohead", "id": "UCq19"}],
                "album": "OK Computer",
                "durationMs": 263_000,
                "artworkUrl": "https://lh3.example/w544",
                "sourceUrl": "https://music.youtube.com/watch?v=rU9wbh7xWhY",
            },
        )
        self.assertEqual(client.calls, [("get_watch_playlist", "rU9wbh7xWhY", 1)])

    def test_matches_by_id_not_position(self):
        client = FakeClient(watch=watch(watch_track("9RfVp-GhKfs", "Creep"), watch_track("rU9wbh7xWhY", "Lucky")))
        self.assertEqual(YouTubeMusicSource(client).get_track("rU9wbh7xWhY")["title"], "Lucky")

    def assert_source_error_not_not_found(self, client):
        # Regression: a bot check was once reported as not_found. Ambiguous
        # refusals must never claim the track is gone.
        with self.assertRaises(SourceError) as ctx:
            YouTubeMusicSource(client).get_track("rU9wbh7xWhY")
        self.assertNotIsInstance(ctx.exception, NotFound)
        self.assertEqual(ctx.exception.code, "source")

    def test_response_without_the_track_is_not_not_found(self):
        self.assert_source_error_not_not_found(FakeClient(watch=watch(watch_track("9RfVp-GhKfs", "Creep"))))
        self.assert_source_error_not_not_found(FakeClient(watch=watch()))
        self.assert_source_error_not_not_found(FakeClient(watch={"unexpected": True}))

    def test_server_refusal_is_not_not_found(self):
        self.assert_source_error_not_not_found(
            FakeClient(error=YTMusicServerError("No content returned by the server."))
        )

    def test_offline_is_network_error(self):
        with self.assertRaises(NetworkError):
            YouTubeMusicSource(FakeClient(error=requests.ConnectionError())).get_track("rU9wbh7xWhY")

    def test_invalid_id_is_rejected_without_calling_youtube(self):
        client = FakeClient(watch=watch())
        for bad in ["", "short", "has spaces!", "x" * 12, None]:
            with self.assertRaises(InvalidRequest):
                YouTubeMusicSource(client).get_track(bad)
        self.assertEqual(client.calls, [])


class HelperTests(unittest.TestCase):
    def test_parse_duration(self):
        self.assertEqual(parse_duration("4:19"), 259)
        self.assertEqual(parse_duration("1:02:03"), 3723)
        for bad in [None, "", "abc", "4:1x", 42]:
            self.assertIsNone(parse_duration(bad))

    def test_largest_thumbnail(self):
        self.assertIsNone(largest_thumbnail(None))
        self.assertIsNone(largest_thumbnail([{"width": 10}]))  # no url
        self.assertEqual(largest_thumbnail([{"url": "a"}, {"url": "b", "width": 2, "height": 2}]), "b")


if __name__ == "__main__":
    unittest.main()


class LoudnessTests(unittest.TestCase):
    def test_the_played_formats_loudness(self):
        from tunewell_source.youtube import loudness_of
        song = {"streamingData": {"adaptiveFormats": [
            {"itag": 137, "mimeType": "video/mp4", "loudnessDb": 9},
            {"itag": 140, "mimeType": "audio/mp4", "loudnessDb": -1.5},
            {"itag": 251, "mimeType": "audio/webm; codecs=\"opus\"", "loudnessDb": -1.4300003},
        ]}}
        self.assertEqual(loudness_of(song), -1.43)
        self.assertEqual(loudness_of({"streamingData": {"adaptiveFormats": [{"itag": 140, "mimeType": "audio/mp4", "loudnessDb": 2}]}}), 2.0)
        self.assertIsNone(loudness_of({"streamingData": {}}))
        self.assertIsNone(loudness_of(None))
