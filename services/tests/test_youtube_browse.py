import unittest

from tunewell_source.errors import InvalidRequest, NetworkError, NotFound
from tunewell_source.youtube_browse import Browse

import requests


def runs(*texts, browse_id=None):
    out = []
    for t in texts:
        r = {"text": t}
        if browse_id and t == texts[0]:
            r["navigationEndpoint"] = {"browseEndpoint": {"browseId": browse_id}}
        out.append(r)
    return {"runs": out}


def page(*sections, header=None):
    p = {"contents": {"singleColumnBrowseResultsRenderer": {"tabs": [{"tabRenderer": {"content": {"sectionListRenderer": {"contents": list(sections)}}}}]}}}
    if header:
        p["header"] = {"musicHeaderRenderer": {"title": runs(header)}}
    return p


def thumbs(url):
    return {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [{"url": url, "width": 226, "height": 226}]}}}


def two_row(title, browse_id, subtitle_runs):
    return {"musicTwoRowItemRenderer": {"title": runs(title), "subtitle": {"runs": subtitle_runs}, "thumbnailRenderer": thumbs(f"https://img/{browse_id}"),
                                        "navigationEndpoint": {"browseEndpoint": {"browseId": browse_id}}}}


def shelf(title, *items):
    return {"musicCarouselShelfRenderer": {"header": {"musicCarouselShelfBasicHeaderRenderer": {"title": runs(title)}}, "contents": list(items)}}


def genre_button(title, params, color):
    return {"musicNavigationButtonRenderer": {"buttonText": runs(title), "solid": {"leftStripeColor": color},
                                              "clickCommand": {"browseEndpoint": {"browseId": "FEmusic_moods_and_genres_category", "params": params}}}}


class FakeClient:
    def __init__(self, pages=None, charts=None, search=None, podcast=None, error=None):
        self.pages, self._charts, self._search, self._podcast, self.error = pages or {}, charts, search, podcast, error
        self.requests = []

    def _send_request(self, endpoint, body):
        self.requests.append(body)
        if self.error:
            raise self.error
        return self.pages[body["browseId"]]

    def get_charts(self, country):
        self.requests.append(country)
        return self._charts

    def search(self, query, filter=None, limit=None):
        self.requests.append((query, filter))
        return self._search

    def get_podcast(self, show_id):
        return self._podcast


def browse(client):
    return Browse(lambda: client)


class GenresTests(unittest.TestCase):
    def test_groups_with_their_colors(self):
        grid = {"gridRenderer": {"header": {"gridHeaderRenderer": {"title": runs("Genres")}},
                                 "items": [genre_button("Rock", "p-rock", 0xFF00A513), {"other": {}}, genre_button("", "p-x", 1)]}}
        result = browse(FakeClient({"FEmusic_moods_and_genres": page(grid)})).genres()
        self.assertEqual(result, {"groups": [{"title": "Genres", "items": [{"id": "p-rock", "title": "Rock", "color": "#00a513"}]}]})

    def test_a_page_without_genres_is_an_error(self):
        with self.assertRaises(Exception):
            browse(FakeClient({"FEmusic_moods_and_genres": page()})).genres()

    def test_network_failures_are_reported_as_such(self):
        with self.assertRaises(NetworkError):
            browse(FakeClient(error=requests.ConnectionError("down"))).genres()


class GenreTests(unittest.TestCase):
    def test_playlists_and_albums_by_shelf_without_songs(self):
        songs = {"musicCarouselShelfRenderer": {"header": {"musicCarouselShelfBasicHeaderRenderer": {"title": runs("Songs")}},
                                                "contents": [{"musicResponsiveListItemRenderer": {}}]}}
        featured = shelf("Featured playlists", two_row("Rock Hits", "VLRDCLAK5uy_rock", [{"text": "Muse"}, {"text": ", "}, {"text": "Blur"}]))
        community = shelf("Community playlists", two_row("Not a phase", "VLPLabc", [{"text": "Playlist"}, {"text": " • "}, {"text": "Ana"}]))
        album_runs = [{"text": "Album"}, {"text": " • "}, {"text": "Linkin Park", "navigationEndpoint": {"browseEndpoint": {"browseId": "UClp"}}}, {"text": " • "}, {"text": "2003"}]
        albums = shelf("Albums", two_row("Meteora", "MPREb_met", album_runs))
        client = FakeClient({"FEmusic_moods_and_genres_category": page(songs, featured, community, albums, header="Rock")})
        result = browse(client).genre("p-rock")
        self.assertEqual(client.requests, [{"browseId": "FEmusic_moods_and_genres_category", "params": "p-rock"}])
        self.assertEqual(result["title"], "Rock")
        self.assertEqual([s["title"] for s in result["shelves"]], ["Featured playlists", "Community playlists", "Albums"])
        self.assertEqual(result["shelves"][0]["playlists"], [{"id": "RDCLAK5uy_rock", "title": "Rock Hits", "author": "Muse, Blur", "trackCount": None, "artworkUrl": "https://img/VLRDCLAK5uy_rock"}])
        self.assertEqual(result["shelves"][1]["playlists"][0]["author"], "Ana")
        self.assertEqual(result["shelves"][2]["albums"], [{"id": "MPREb_met", "title": "Meteora", "kind": "Album", "year": "2003", "artworkUrl": "https://img/MPREb_met",
                                                           "artistRefs": [{"name": "Linkin Park", "id": "UClp"}]}])

    def test_no_genre_is_an_invalid_request(self):
        with self.assertRaises(InvalidRequest):
            browse(FakeClient()).genre("  ")


class ChartsTests(unittest.TestCase):
    RAW = {
        "countries": {"selected": {"text": "Global"}, "options": ["ZZ", "US"]},
        "videos": [{"title": "Top 100 Live Performances", "playlistId": "PLlive"},
                   {"title": "Top 100 Music Videos Global", "playlistId": "PLtop", "thumbnails": [{"url": "https://img/top", "width": 576, "height": 576}]}],
        "genres": [{"title": "Top 50 Jazz", "playlistId": "VLPLjazz", "thumbnails": []}],
        "artists": [{"title": "Someone", "browseId": "UCsome", "rank": "1", "trend": "up", "thumbnails": []}, {"title": "No id"}],
    }

    def test_chart_playlists_and_top_artists(self):
        client = FakeClient(charts=self.RAW)
        result = browse(client).charts("us")
        self.assertEqual(client.requests, ["US"])
        self.assertEqual(result["country"], "US")
        self.assertEqual(result["countries"], ["ZZ", "US"])
        self.assertEqual([(p["id"], p["title"]) for p in result["playlists"]], [("PLtop", "Top 100 Music Videos Global"), ("PLjazz", "Top 50 Jazz"), ("PLlive", "Top 100 Live Performances")])
        self.assertEqual(result["artists"], [{"id": "UCsome", "name": "Someone", "artworkUrl": None, "rank": 1, "trend": "up"}])

    def test_the_world_by_default_and_bad_codes_refused(self):
        client = FakeClient(charts=self.RAW)
        self.assertEqual(browse(client).charts()["country"], "ZZ")
        with self.assertRaises(InvalidRequest):
            browse(client).charts("USA")


class ArtistsTests(unittest.TestCase):
    def test_artists_by_name_in_order_without_the_missing_or_repeated(self):
        known = {"Björk": {"id": "UCb", "name": "Björk", "artworkUrl": None}, "Bjork": {"id": "UCb", "name": "Björk", "artworkUrl": None},
                 "Portishead": {"id": "UCp", "name": "Portishead", "artworkUrl": "https://img/p"}}

        def find(name):
            if name not in known:
                raise NotFound(name)
            return known[name]

        result = Browse(lambda: None, find).artists(["Portishead", "Nobody", "Björk", "Bjork", " "])
        self.assertEqual([a["id"] for a in result["artists"]], ["UCp", "UCb"])

    def test_no_names_no_lookups(self):
        self.assertEqual(Browse(lambda: None, lambda n: 1 / 0).artists([]), {"artists": []})


class PodcastTests(unittest.TestCase):
    def test_popular_shows_are_the_first_shelf_of_shows(self):
        popular = shelf("Popular shows", two_row("The Rest Is History", "MPSPPLhist", [{"text": "Goalhanger"}]), two_row("A playlist", "VLPLx", []))
        later = shelf("More shows", two_row("Other", "MPSPPLother", []))
        result = browse(FakeClient({"FEmusic_non_music_audio": page(popular, later)})).podcasts()
        self.assertEqual(result, {"shows": [{"id": "MPSPPLhist", "title": "The Rest Is History", "author": "Goalhanger", "trackCount": None, "artworkUrl": "https://img/MPSPPLhist"}]})

    def test_shows_on_a_topic_come_from_podcast_search(self):
        client = FakeClient(search=[{"resultType": "podcast", "title": "History Hour", "browseId": "MPSPPLh"}, {"title": "Not a show", "browseId": "UCx"}])
        result = browse(client).podcasts("true crime")
        self.assertEqual(client.requests, [("true crime", "podcasts")])
        self.assertEqual([s["id"] for s in result["shows"]], ["MPSPPLh"])

    def test_well_known_shows_by_name_come_first_once(self):
        results = {
            "crime junkie": [{"title": "Crime Junkie: #1 True Crime", "browseId": "MPSPPLcj"}],
            "serial": [{"title": "Something else entirely", "browseId": "MPSPPLx"}],  # not the show asked for
            "true crime": [{"title": "True Crime Garage", "browseId": "MPSPPLg"}, {"title": "Crime Junkie", "browseId": "MPSPPLcj"}],
        }

        class ByQuery(FakeClient):
            def search(self, query, filter=None, limit=None):
                return results[query.lower()]

        result = browse(ByQuery()).podcasts("true crime", ["Crime Junkie", "Serial"])
        self.assertEqual([s["id"] for s in result["shows"]], ["MPSPPLcj", "MPSPPLg"])

    def test_a_show_reads_as_a_playlist_of_episodes(self):
        raw = {"title": "History Hour", "author": {"name": "BBC", "id": "UCbbc"}, "description": "Weekly", "thumbnails": [],
               "episodes": [{"title": "Rome", "videoId": "vid00000001", "duration": "1 hr 5 min", "thumbnails": []}, {"title": "No video"}]}
        result = browse(FakeClient(podcast=raw)).podcast("MPSPPLh")
        self.assertEqual(result["title"], "History Hour")
        self.assertEqual(result["author"], "BBC")
        self.assertEqual(len(result["tracks"]), 1)
        episode = result["tracks"][0]
        self.assertEqual((episode["sourceId"], episode["artist"], episode["durationMs"]), ("vid00000001", "BBC", 3_900_000))
        self.assertEqual(episode["artistRefs"], [{"name": "BBC", "id": "UCbbc"}])

    def test_only_shows_are_opened_as_shows(self):
        with self.assertRaises(InvalidRequest):
            browse(FakeClient()).podcast("PLsomething")


if __name__ == "__main__":
    unittest.main()
