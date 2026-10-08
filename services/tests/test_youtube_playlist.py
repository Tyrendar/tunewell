import json
import os
import threading
import time
import unittest
from pathlib import Path

import tunewell_source.youtube_playlist as yp
from tunewell_source.errors import InvalidRequest, NetworkError, NotFound
from tunewell_source.youtube_playlist import PlaylistJobs, normalize_entry, playlist_id_from

PL = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"
CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "youtube_playlist.json"


def entry(video_id, title, channel="Radiohead - Topic", seconds=240, **extra):
    """A yt-dlp flat playlist entry."""
    return {"_type": "url", "ie_key": "Youtube", "id": video_id, "url": f"https://www.youtube.com/watch?v={video_id}",
            "title": title, "channel": channel, "channel_id": "UCtopicRadioheadTopic001", "duration": seconds,
            "thumbnails": [{"url": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg", "width": 480, "height": 360}], **extra}


ENTRIES = [
    entry("kpkpkpkpkp1", "Karma Police"),
    entry("prprprprpr1", "[Private video]", channel=None, seconds=None),
    entry("vevovevove1", "Radiohead - No Surprises (Official Video)", channel="RadioheadVEVO"),
    entry("delddeldde1", "[Deleted video]", channel=None, seconds=None),
    entry("membmembmb1", "Members special", availability="subscriber_only"),
    entry("livelivelv1", "Live now", live_status="is_live"),
    entry("kpkpkpkpkp1", "Karma Police"),  # repeated (the UI decides)
]


def info(entries, **extra):
    count = len(entries) if hasattr(entries, "__len__") else None  # lazily read entries can't be counted
    return {"id": PL, "title": "Road trip", "description": "Songs for the car", "playlist_count": count,
            "thumbnails": [{"url": "https://i.ytimg.com/pl/small.jpg", "width": 120, "height": 90},
                           {"url": "https://i.ytimg.com/pl/large.jpg", "width": 640, "height": 480}],
            "entries": entries, **extra}


def wait_until(predicate, timeout=5):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


class LinkTests(unittest.TestCase):
    def test_every_kind_of_playlist_link(self):
        for link in [
            f"https://www.youtube.com/playlist?list={PL}",
            f"https://www.youtube.com/watch?v=kpkpkpkpkp1&list={PL}&index=3",
            f"https://music.youtube.com/playlist?list={PL}&si=x",
            f"https://music.youtube.com/browse/VL{PL}?list=VL{PL}",
            f"https://youtu.be/kpkpkpkpkp1?list={PL}",
            f"youtube.com/playlist?list={PL}",
            PL,
        ]:
            with self.subTest(link=link):
                self.assertEqual(playlist_id_from(link), PL)
        self.assertEqual(playlist_id_from("https://music.youtube.com/playlist?list=OLAK5uy_kq0qkZbd3K1Ng0aowxHEJ"), "OLAK5uy_kq0qkZbd3K1Ng0aowxHEJ")

    def test_explains_links_that_cant_be_imported(self):
        cases = {
            "": "Paste",
            "https://www.youtube.com/watch?v=kpkpkpkpkp1": "single video",
            "https://www.youtube.com/playlist?list=LL": "Liked videos list is private",
            "https://www.youtube.com/playlist?list=WL": "Watch later list is private",
            "https://evil.example/youtube.com/playlist?list=" + PL: "isn't a YouTube link",
            "radiohead": "isn't a YouTube playlist link",
            "https://www.youtube.com/playlist?list=short": "isn't a YouTube playlist link",
        }
        for link, why in cases.items():
            with self.subTest(link=link), self.assertRaises(InvalidRequest) as caught:
                playlist_id_from(link)
            self.assertIn(why, str(caught.exception))


class EntryTests(unittest.TestCase):
    def test_a_topic_channel_gives_the_artist_and_their_id(self):
        track, why = normalize_entry(entry("kpkpkpkpkp1", "Karma Police"))
        self.assertIsNone(why)
        self.assertEqual((track["sourceId"], track["title"], track["artist"], track["durationMs"]), ("kpkpkpkpkp1", "Karma Police", "Radiohead", 240_000))
        self.assertEqual(track["artistRefs"], [{"name": "Radiohead", "id": "UCtopicRadioheadTopic001"}])

    def test_other_channels_are_tidied_and_found_by_name(self):
        track, _ = normalize_entry(entry("vevovevove1", "Radiohead - No Surprises (Official Video)", channel="RadioheadVEVO"))
        self.assertEqual((track["title"], track["artist"]), ("No Surprises", "Radiohead"))
        self.assertEqual(track["artistRefs"], [{"name": "Radiohead", "id": None}])

    def test_unplayable_entries_say_why(self):
        reasons = [normalize_entry(e)[1] for e in ENTRIES[1:6]]
        self.assertEqual(reasons, ["private", None, "deleted", "members only", "a live stream"])
        self.assertEqual(normalize_entry({"id": "x"})[1], "not a video")
        self.assertEqual(normalize_entry(entry("upupupupup1", "Soon", live_status="is_upcoming"))[1], "not released yet")


class RedirectTests(unittest.TestCase):
    def test_follows_pointers_to_the_real_playlist(self):
        seen = []

        def extract(url, ie_key=None):
            seen.append((url, ie_key))
            if url == "start":
                return {"_type": "url", "url": "middle", "ie_key": "YoutubeTab"}
            if url == "middle":
                return {"_type": "url_transparent", "url": "real"}
            return info([entry("kpkpkpkpkp1", "Karma Police")])

        result = yp.follow_redirects(extract, "start")
        self.assertEqual(result["title"], "Road trip")
        self.assertEqual(seen, [("start", None), ("middle", "YoutubeTab"), ("real", None)])

    def test_stops_after_a_few_hops(self):
        calls = []
        yp.follow_redirects(lambda url, ie_key=None: calls.append(url) or {"_type": "url", "url": "again"}, "start")
        self.assertEqual(len(calls), 4)


class JobTests(unittest.TestCase):
    def test_reads_the_playlist_with_progress_then_gives_songs_and_skipped(self):
        gate = threading.Event()

        def slow():
            for i, e in enumerate(ENTRIES):
                if i == 3:
                    gate.wait(5)  # pause mid-way so progress can be seen
                yield e

        jobs = PlaylistJobs(read=lambda pid: info(slow(), playlist_count=len(ENTRIES)))
        started = jobs.start(f"https://www.youtube.com/playlist?list={PL}")
        self.assertEqual(started["playlistId"], PL)
        job = started["jobId"]
        self.assertTrue(wait_until(lambda: jobs.status(job)["fetched"] == 3))
        mid = jobs.status(job)
        self.assertEqual((mid["state"], mid["title"], mid["total"], mid["tracks"]), ("running", "Road trip", 7, []), "songs only when done")
        gate.set()
        self.assertTrue(wait_until(lambda: jobs.status(job)["state"] == "done"))
        done = jobs.status(job)
        self.assertEqual([t["sourceId"] for t in done["tracks"]], ["kpkpkpkpkp1", "vevovevove1", "kpkpkpkpkp1"])
        self.assertEqual([(s["position"], s["reason"]) for s in done["skipped"]], [(2, "private"), (4, "deleted"), (5, "members only"), (6, "a live stream")])
        self.assertEqual((done["artworkUrl"], done["description"]), ("https://i.ytimg.com/pl/large.jpg", "Songs for the car"))

    def test_cancel_stops_reading(self):
        read_count = []

        def endless():
            while True:
                read_count.append(1)
                time.sleep(0.005)
                yield entry("kpkpkpkpkp1", "Karma Police")

        jobs = PlaylistJobs(read=lambda pid: info(endless(), playlist_count=None))
        job = jobs.start(PL)["jobId"]
        self.assertTrue(wait_until(lambda: jobs.status(job)["fetched"] > 3))
        jobs.cancel(job)
        self.assertTrue(wait_until(lambda: jobs.status(job)["state"] == "cancelled"))
        stopped_at = len(read_count)
        time.sleep(0.05)
        self.assertLessEqual(len(read_count), stopped_at + 1)

    def test_a_missing_playlist_and_a_dropped_connection_are_told_apart(self):
        def missing(pid):
            raise Exception("ERROR: [youtube:tab] PLxyz: The playlist does not exist.")

        def dropped():
            yield entry("kpkpkpkpkp1", "Karma Police")
            raise ConnectionError("Connection reset by peer")

        for read, code in [(missing, NotFound.code), (lambda pid: info(dropped()), NetworkError.code)]:
            jobs = PlaylistJobs(read=read)
            job = jobs.start(PL)["jobId"]
            self.assertTrue(wait_until(lambda: jobs.status(job)["state"] == "failed"))
            self.assertEqual(jobs.status(job)["error"]["code"], code)

    def test_very_long_playlists_stop_at_the_limit(self):
        original = yp.MAX_ITEMS
        yp.MAX_ITEMS = 3
        try:
            jobs = PlaylistJobs(read=lambda pid: info([entry(f"vid{i:08d}", f"Song {i}") for i in range(10)]))
            job = jobs.start(PL)["jobId"]
            self.assertTrue(wait_until(lambda: jobs.status(job)["state"] == "done"))
            done = jobs.status(job)
            self.assertEqual((len(done["tracks"]), done["truncated"]), (3, True))
        finally:
            yp.MAX_ITEMS = original

    def test_unknown_jobs_are_refused(self):
        with self.assertRaises(InvalidRequest):
            PlaylistJobs(read=lambda pid: info([])).status("nope")

    def test_finished_status_matches_the_shared_contract(self):
        jobs = PlaylistJobs(read=lambda pid: info(ENTRIES[:3]))
        job = jobs.start(PL)["jobId"]
        self.assertTrue(wait_until(lambda: jobs.status(job)["state"] == "done"))
        output = jobs.status(job)
        if os.environ.get("UPDATE_CONTRACTS"):
            CONTRACT.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.assertEqual(output, json.loads(CONTRACT.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
