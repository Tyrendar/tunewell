"""Metadata lookups against canned MusicBrainz and Last.fm answers (no network)."""

import unittest

from tunewell_source.errors import InvalidRequest, NetworkError
from tunewell_source.metadata import MB_INTERVAL_SECONDS, Metadata, clean_title, name_key

KEY = "0123456789abcdef0123456789abcdef"


class Response:
    def __init__(self, data, status=200):
        self.data, self.status_code = data, status

    def json(self):
        if isinstance(self.data, Exception):
            raise self.data
        return self.data


class FakeWeb:
    """Answers by URL and method; records what was asked and when."""

    def __init__(self, routes):
        self.routes, self.calls, self.now = routes, [], 0.0

    def get(self, url, params=None, headers=None, **_):
        self.calls.append((url, dict(params or {}), dict(headers or {}), self.now))
        for match, answer in self.routes:
            if match(url, params or {}):
                if isinstance(answer, _Next):
                    answer = next(answer.answers)
                if isinstance(answer, Exception):
                    raise answer
                return answer
        return Response({}, 404)

    def clock(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class _Next:
    """A route answering differently each time."""

    def __init__(self, answers):
        self.answers = answers


def mb_search(*artists):
    return Response({"artists": list(artists)})


PORTISHEAD = {"id": "mb-1", "name": "Portishead", "sort-name": "Portishead", "score": 100, "country": "GB"}
PORTISHEAD_DETAIL = Response({
    "country": "GB",
    "genres": [{"name": "trip hop", "count": 12}, {"name": "electronic", "count": 3}],
    "tags": [{"name": "trip hop", "count": 12}, {"name": "bristol", "count": 4}],
})
LASTFM_TAGS = Response({"toptags": {"tag": [{"name": "Trip-Hop", "count": 100}, {"name": "Dark", "count": 40}, {"name": "seen live", "count": 5}]}})
LASTFM_SIMILAR = Response({"similarartists": {"artist": [{"name": "Massive Attack", "match": "1"}, {"name": "Tricky", "match": "0.62"}]}})


LB_SIMILAR = Response([
    {"artist_mbid": "ma", "name": "Massive Attack", "score": 1000},
    {"artist_mbid": "tr", "name": "Tricky", "score": 800},
    {"artist_mbid": "rh", "name": "Radiohead", "score": 500},
])


def is_lb(url, params):
    return "listenbrainz" in url


def is_mb(path):
    return lambda url, params: url.endswith("/ws/2/" + path)


def is_lastfm(method):
    return lambda url, params: "audioscrobbler" in url and params.get("method") == method


def service(routes):
    web = FakeWeb(routes)
    return Metadata(get=web.get, clock=web.clock, sleep=web.sleep), web


class ArtistTests(unittest.TestCase):
    def test_genres_tags_and_similar_artists_from_both(self):
        meta, web = service([
            (is_mb("artist"), mb_search(PORTISHEAD)),
            (is_mb("artist/mb-1"), PORTISHEAD_DETAIL),
            (is_lastfm("artist.gettoptags"), LASTFM_TAGS),
            (is_lastfm("artist.getsimilar"), LASTFM_SIMILAR),
            (is_lb, LB_SIMILAR),
        ])
        a = meta.artist("Portishead", KEY)
        self.assertEqual((a["mbid"], a["country"]), ("mb-1", "GB"))
        self.assertIn({"name": "trip hop", "count": 12, "source": "musicbrainz", "genre": True}, a["tags"])
        self.assertIn({"name": "bristol", "count": 4, "source": "musicbrainz", "genre": False}, a["tags"])
        self.assertEqual(sum(t["name"] == "trip hop" and t["source"] == "musicbrainz" for t in a["tags"]), 1, "a genre isn't repeated as a tag")
        self.assertIn({"name": "Dark", "count": 40, "source": "lastfm", "genre": False}, a["tags"])
        # Last.fm's and ListenBrainz's similar artists, each once, as alike as either says.
        self.assertEqual(a["similar"], [{"name": "Massive Attack", "match": 1.0}, {"name": "Tricky", "match": 0.8}, {"name": "Radiohead", "match": 0.5}])
        self.assertEqual(a["sources"], {"musicbrainz": "ok", "listenbrainz": "ok", "lastfm": "ok"})
        lastfm = [c for c in web.calls if "audioscrobbler" in c[0]]
        self.assertEqual(lastfm[0][1].get("mbid"), "mb-1", "Last.fm is asked by MusicBrainz id when known")

    def test_identifies_itself_to_musicbrainz_and_waits_a_second_between_requests(self):
        meta, web = service([(is_mb("artist"), mb_search(PORTISHEAD)), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL)])
        meta.artist("Portishead")
        meta.artist("Portishead")
        mb = [c for c in web.calls if "musicbrainz" in c[0]]
        self.assertTrue(all("Tunewell" in c[2]["User-Agent"] for c in mb))
        times = [c[3] for c in mb]
        self.assertTrue(all(b - a >= MB_INTERVAL_SECONDS - 1e-9 for a, b in zip(times, times[1:])), times)

    def test_a_search_hit_by_someone_else_is_not_taken(self):
        other = {"id": "x", "name": "Portishead Tribute Band", "score": 95}
        meta, _ = service([(is_mb("artist"), mb_search(other, {"id": "y", "name": "Portishead", "score": 60}))])
        a = meta.artist("Portishead")
        self.assertIsNone(a["mbid"])
        self.assertEqual(a["sources"]["musicbrainz"], "not_found")

    def test_matches_by_alias_and_ignores_case_and_accents(self):
        hit = {"id": "mb-h", "name": "Hichkas", "score": 100, "aliases": [{"name": "هیچکس"}]}
        meta, _ = service([(is_mb("artist"), mb_search(hit)), (is_mb("artist/mb-h"), Response({"genres": [{"name": "persian hip hop", "count": 2}]}))])
        self.assertEqual(meta.artist("هیچکس")["mbid"], "mb-h")
        self.assertEqual(name_key("Beyoncé"), name_key("beyonce"))

    def test_with_your_songs_a_namesake_is_told_apart(self):
        french = {"id": "fr", "name": "Yas", "score": 100}
        persian = {"id": "ir", "name": "Yas", "score": 98}
        songs = lambda *found: (is_mb("recording"), Response({"recordings": list(found)}))
        meta, web = service([
            songs({"title": "Something Else", "artist-credit": [{"artist": {"id": "fr"}}]}, {"title": "Az Ma Behtar", "artist-credit": [{"artist": {"id": "ir"}}]}),
            (is_mb("artist"), mb_search(french, persian)),
            (is_mb("artist/ir"), Response({"country": "IR", "genres": [{"name": "persian hip hop", "count": 3}]})),
        ])
        a = meta.artist("Yas", titles=["Az Ma Behtar (Official Video)"])
        self.assertEqual((a["mbid"], a["country"]), ("ir", "IR"))
        query = [c for c in web.calls if c[0].endswith("/ws/2/recording")]
        self.assertEqual(len(query), 1, "all namesakes checked in one request")
        self.assertIn("arid:fr OR arid:ir", query[0][1]["query"])
        meta, _ = service([songs(), (is_mb("artist"), mb_search(french))])
        self.assertEqual(meta.artist("Yas", titles=["Az Ma Behtar"])["sources"]["musicbrainz"], "not_found", "rather nothing than someone else")

    def test_listenbrainz_needs_no_key_and_its_failure_costs_nothing_else(self):
        meta, _ = service([(is_mb("artist"), mb_search(PORTISHEAD)), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL), (is_lb, LB_SIMILAR)])
        a = meta.artist("Portishead")
        self.assertEqual([s["name"] for s in a["similar"]], ["Massive Attack", "Tricky", "Radiohead"])
        meta, _ = service([(is_mb("artist"), mb_search(PORTISHEAD)), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL), (is_lb, Response({}, 500))])
        a = meta.artist("Portishead")
        self.assertEqual((a["sources"]["listenbrainz"], a["mbid"], a["similar"]), ("error", "mb-1", []))
        self.assertTrue(a["tags"], "MusicBrainz's answer is kept")

    def test_without_a_key_last_fm_is_skipped(self):
        meta, web = service([(is_mb("artist"), mb_search(PORTISHEAD)), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL)])
        a = meta.artist("Portishead")
        self.assertEqual(a["sources"]["lastfm"], "skipped")
        self.assertFalse(any("audioscrobbler" in c[0] for c in web.calls))

    def test_rate_limits_and_failures_are_reported_per_provider(self):
        meta, _ = service([(is_mb("artist"), Response({}, 503)), (is_lastfm("artist.gettoptags"), LASTFM_TAGS), (is_lastfm("artist.getsimilar"), LASTFM_SIMILAR)])
        a = meta.artist("Portishead", KEY)
        self.assertEqual(a["sources"], {"musicbrainz": "rate_limited", "lastfm": "ok"})
        self.assertTrue(a["tags"], "Last.fm's answer is kept")
        meta, _ = service([(is_mb("artist"), mb_search(PORTISHEAD)), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL), (is_lastfm("artist.gettoptags"), Response({"error": 29, "message": "Rate limit"}))])
        self.assertEqual(meta.artist("Portishead", KEY)["sources"]["lastfm"], "rate_limited")

    def test_a_busy_musicbrainz_is_tried_once_more_after_a_pause(self):
        answers = iter([Response({}, 503), mb_search(PORTISHEAD)])
        meta, web = service([(is_mb("artist"), None), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL)])
        web.routes[0] = (is_mb("artist"), _Next(answers))
        self.assertEqual(meta.artist("Portishead")["mbid"], "mb-1")
        searches = [c for c in web.calls if c[0].endswith("/ws/2/artist")]
        self.assertGreaterEqual(searches[1][3] - searches[0][3], 3)

    def test_nothing_reachable_is_an_error_to_back_off_from(self):
        meta, _ = service([(lambda u, p: True, OSError("offline"))])
        with self.assertRaises(NetworkError):
            meta.artist("Portishead", KEY)

    def test_a_rejected_key_is_reported(self):
        meta, _ = service([(is_mb("artist"), mb_search(PORTISHEAD)), (is_mb("artist/mb-1"), PORTISHEAD_DETAIL), (is_lastfm("artist.gettoptags"), Response({"error": 10, "message": "Invalid API key"}, 403))])
        self.assertEqual(meta.artist("Portishead", KEY)["sources"]["lastfm"], "bad_key")

    def test_validates_input(self):
        meta, _ = service([])
        for args in (("",), ("x", "not-a-key"), (None,)):
            with self.subTest(args=args), self.assertRaises(InvalidRequest):
                meta.artist(*args)


class SimilarTracksTests(unittest.TestCase):
    def test_songs_listeners_also_play(self):
        meta, web = service([(is_lastfm("track.getsimilar"), Response({"similartracks": {"track": [
            {"name": "Teardrop", "artist": {"name": "Massive Attack"}, "match": "0.9"},
            {"name": "", "artist": {"name": "X"}},
            {"name": "Overcome", "artist": {"name": "Tricky"}, "match": 0.4},
        ]}}))])
        found = meta.similar_tracks("Portishead", "Roads (Official Video)", KEY)
        self.assertEqual(found["tracks"], [{"artist": "Massive Attack", "title": "Teardrop", "match": 0.9}, {"artist": "Tricky", "title": "Overcome", "match": 0.4}])
        self.assertEqual(web.calls[0][1]["track"], "Roads")

    def test_without_a_key_nothing_is_asked(self):
        meta, web = service([])
        self.assertEqual(meta.similar_tracks("Portishead", "Roads"), {"tracks": [], "sources": {"lastfm": "skipped"}})
        self.assertEqual(web.calls, [])


class TrackTests(unittest.TestCase):
    RECORDINGS = Response({"recordings": [
        {"id": "r-2", "title": "Roads", "score": 100, "first-release-date": "1997-06-01",
         "artist-credit": [{"name": "Portishead"}], "releases": [{"title": "Roads (live)", "release-group": {"primary-type": "Single"}}]},
        {"id": "r-1", "title": "Roads", "score": 100, "first-release-date": "1994-08-22",
         "artist-credit": [{"name": "Portishead"}], "releases": [{"title": "Dummy", "release-group": {"primary-type": "Album"}}],
         "tags": [{"name": "trip hop", "count": 3}]},
        {"id": "r-x", "title": "Roads", "score": 100, "first-release-date": "1980", "artist-credit": [{"name": "Someone Else"}]},
    ]})

    def test_release_year_is_the_earliest_and_album_the_album(self):
        meta, web = service([(is_mb("recording"), self.RECORDINGS), (is_lastfm("track.gettoptags"), Response({"toptags": {"tag": {"name": "melancholic", "count": 100}}}))])
        t = meta.track("Portishead", "Roads (Official Video)", KEY)
        self.assertEqual((t["releaseYear"], t["album"]), (1994, "Dummy"))
        self.assertIn({"name": "melancholic", "count": 100, "source": "lastfm", "genre": False}, t["tags"])
        query = [c for c in web.calls if "recording" in c[0]][0][1]["query"]
        self.assertIn('recording:"Roads"', query, "YouTube extras are left out of the search")

    def test_live_recordings_dont_set_the_year_or_album(self):
        live = {"id": "l", "title": "Roads", "score": 100, "first-release-date": "1992", "artist-credit": [{"name": "Portishead"}],
                "releases": [{"title": "Live", "release-group": {"primary-type": "Album", "secondary-types": ["Live"]}}]}
        studio = {"id": "s", "title": "Roads", "score": 100, "first-release-date": "1994-08-22", "artist-credit": [{"name": "Portishead"}],
                  "releases": [{"title": "Best Of", "date": "2001", "release-group": {"primary-type": "Album", "secondary-types": ["Compilation"]}},
                               {"title": "Dummy", "date": "1994-08-22", "release-group": {"primary-type": "Album"}}]}
        meta, _ = service([(is_mb("recording"), Response({"recordings": [live, studio]}))])
        t = meta.track("Portishead", "Roads")
        self.assertEqual((t["releaseYear"], t["album"], t["mbid"]), (1994, "Dummy", "s"))

    def test_unknown_song(self):
        meta, _ = service([(is_mb("recording"), Response({"recordings": []}))])
        t = meta.track("Nobody", "Nothing")
        self.assertEqual((t["releaseYear"], t["sources"]["musicbrainz"]), (None, "not_found"))

    def test_cleans_youtube_titles(self):
        self.assertEqual(clean_title("Roads (Official Music Video) [HD]"), "Roads")
        self.assertEqual(clean_title("Gole Gandom feat. Someone"), "Gole Gandom")
        self.assertEqual(clean_title("Song (Live at Wembley)"), "Song (Live at Wembley)", "real parts of a name stay")


if __name__ == "__main__":
    unittest.main()
