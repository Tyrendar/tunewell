import json
import unittest

from tunewell_source.errors import InvalidRequest, NotFound
from tunewell_source.spotify import parse_link, read, split_artists

PL = "4rnleEAOdmFAbRcNCgZMpY"


def page(entity):
    data = {"props": {"pageProps": {"state": {"data": {"entity": entity}}}}}
    return f'<html><script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script></html>'


def item(title, artists, ms=200000, track_id="7dS5EaCoMnN7DzlpT6aRn2"):
    return {"uri": f"spotify:track:{track_id}", "title": title, "subtitle": artists, "duration": ms, "entityType": "track"}


class LinkTests(unittest.TestCase):
    def test_every_kind_of_link(self):
        for link in [
            f"https://open.spotify.com/playlist/{PL}?si=abc",
            f"https://open.spotify.com/intl-de/playlist/{PL}",
            f"https://open.spotify.com/embed/playlist/{PL}",
            f"spotify:playlist:{PL}",
            f"open.spotify.com/playlist/{PL}",
            PL,
        ]:
            self.assertEqual(parse_link(link), ("playlist", PL), link)
        self.assertEqual(parse_link(f"https://open.spotify.com/album/{PL}"), ("album", PL))

    def test_other_links_are_refused(self):
        for link in ["https://open.spotify.com/track/7dS5EaCoMnN7DzlpT6aRn2", "https://youtube.com/playlist?list=PLx", "", None]:
            with self.assertRaises(InvalidRequest):
                parse_link(link)


class ReadTests(unittest.TestCase):
    def test_a_playlists_songs_with_their_artists(self):
        entity = {"name": "Road trip", "subtitle": "Susanna", "trackList": [
            item("Take Me To Church", "Hozier"), item("Cooler Than Me - Single Mix", "Mike Posner, Gigamesh", 213000, "2V4bv1fNWfTcyRJKmej6Sj"),
            {"title": ""},
        ]}
        fetched = []
        result = read(f"https://open.spotify.com/playlist/{PL}", fetch=lambda url: fetched.append(url) or page(entity))
        self.assertEqual(fetched, [f"https://open.spotify.com/embed/playlist/{PL}"])
        self.assertEqual((result["name"], result["owner"], result["truncated"]), ("Road trip", "Susanna", False))
        self.assertEqual(result["tracks"][1], {"id": "2V4bv1fNWfTcyRJKmej6Sj", "title": "Cooler Than Me - Single Mix",
                                              "artists": ["Mike Posner", "Gigamesh"], "album": None, "durationMs": 213000})
        self.assertEqual(len(result["tracks"]), 2)

    def test_a_full_page_may_be_cut_short(self):
        entity = {"name": "Big", "trackList": [item(f"Song {i}", "A") for i in range(100)]}
        self.assertTrue(read(PL, fetch=lambda url: page(entity))["truncated"])

    def test_an_album_names_its_songs_album(self):
        entity = {"name": "Dummy", "subtitle": "Portishead", "trackList": [item("Roads", "Portishead")]}
        result = read(f"https://open.spotify.com/album/{PL}", fetch=lambda url: page(entity))
        self.assertEqual(result["tracks"][0]["album"], "Dummy")
        self.assertFalse(result["truncated"])

    def test_a_page_without_a_playlist(self):
        with self.assertRaises(NotFound):
            read(PL, fetch=lambda url: '<script id="__NEXT_DATA__" type="application/json">{"props": {}}</script>')

    def test_artists_split(self):
        self.assertEqual(split_artists("A, B, C"), ["A", "B", "C"])
        self.assertEqual(split_artists(None), [])


if __name__ == "__main__":
    unittest.main()
