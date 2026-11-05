"""Stream server tests: real HTTP over localhost, files written by a fake download."""

import http.client
import os
import tempfile
import threading
import time
import unittest

from tunewell_source.audio import Resolved
from tunewell_source.errors import InvalidRequest, SourceError
from tunewell_source.stream import MIN_PREFETCH_BYTES, Stream, StreamServer, StreamService, _prefetch_bytes, parse_range

VIDEO_ID = "rU9wbh7xWhY"


def get(url, headers=None, timeout=10):
    """GET a local URL; returns (status, headers, body)."""
    host, rest = url.split("//", 1)[1].split("/", 1)
    conn = http.client.HTTPConnection(host, timeout=timeout)
    conn.request("GET", "/" + rest, headers=headers or {})
    resp = conn.getresponse()
    body = resp.read()
    conn.close()
    return resp.status, dict(resp.getheaders()), body


class ParseRangeTests(unittest.TestCase):
    def test_forms(self):
        self.assertIsNone(parse_range(None, 100))
        self.assertEqual(parse_range("bytes=0-", 100), (0, 99))
        self.assertEqual(parse_range("bytes=10-19", 100), (10, 19))
        self.assertEqual(parse_range("bytes=90-500", 100), (90, 99))
        self.assertEqual(parse_range("bytes=-10", 100), (90, 99))
        self.assertEqual(parse_range("bytes=0-9,20-29", 100), (0, 9))  # first range only

    def test_unsatisfiable_and_garbage(self):
        self.assertEqual(parse_range("bytes=100-", 100), "invalid")
        self.assertEqual(parse_range("bytes=50-40", 100), "invalid")
        self.assertEqual(parse_range("bytes=-0", 100), "invalid")
        self.assertIsNone(parse_range("items=0-1", 100))
        self.assertIsNone(parse_range("bytes=-", 100))


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.server = StreamServer()
        self.dir = tempfile.mkdtemp()
        self.data = os.urandom(300_000)

    def tearDown(self):
        self.server.close()

    def complete_stream(self):
        path = os.path.join(self.dir, "youtube-x.webm")
        with open(path, "wb") as f:
            f.write(self.data)
        return Stream(path, len(self.data), complete=True)

    def test_serves_whole_file_and_ranges(self):
        url = self.server.add(self.complete_stream())
        status, headers, body = get(url)
        self.assertEqual((status, body), (200, self.data))
        self.assertEqual(headers["Content-Type"], "audio/webm")
        self.assertEqual(headers["Accept-Ranges"], "bytes")

        status, headers, body = get(url, {"Range": "bytes=1000-1999"})
        self.assertEqual((status, body), (206, self.data[1000:2000]))
        self.assertEqual(headers["Content-Range"], f"bytes 1000-1999/{len(self.data)}")

    def test_unsatisfiable_range_is_416(self):
        url = self.server.add(self.complete_stream())
        status, headers, _ = get(url, {"Range": f"bytes={len(self.data)}-"})
        self.assertEqual(status, 416)
        self.assertEqual(headers["Content-Range"], f"bytes */{len(self.data)}")

    def test_unknown_tokens_and_paths_are_404(self):
        url = self.server.add(self.complete_stream())
        base = url.rsplit("/", 1)[0]
        for bad in [base + "/" + "A" * 32, base + "/../etc", f"http://127.0.0.1:{self.server.port}/"]:
            self.assertEqual(get(bad)[0], 404, bad)

    def test_binds_to_localhost_only(self):
        self.assertEqual(self.server._httpd.server_address[0], "127.0.0.1")

    def test_streams_a_growing_file_across_the_final_rename(self):
        final = os.path.join(self.dir, "youtube-g.webm")
        stream = Stream(final, len(self.data), complete=False)
        url = self.server.add(stream)

        def writer():  # like yt-dlp: write .part in pieces, then rename
            with open(stream.part_path, "wb") as f:
                for i in range(0, len(self.data), 50_000):
                    f.write(self.data[i:i + 50_000])
                    f.flush()
                    time.sleep(0.05)
            os.replace(stream.part_path, final)
            stream.complete.set()

        threading.Thread(target=writer).start()
        started = time.monotonic()
        status, _, body = get(url)
        self.assertEqual(status, 200)
        self.assertEqual(body, self.data, "every byte, in order, despite the rename mid-stream")
        self.assertLess(time.monotonic() - started, 5)

    def test_range_ahead_of_the_download_waits_for_it(self):
        final = os.path.join(self.dir, "youtube-w.webm")
        stream = Stream(final, len(self.data), complete=False)
        url = self.server.add(stream)
        with open(stream.part_path, "wb") as f:
            f.write(self.data[:10_000])

        def finish():
            time.sleep(0.3)
            with open(stream.part_path, "ab") as f:
                f.write(self.data[10_000:])
            stream.complete.set()

        threading.Thread(target=finish).start()
        status, _, body = get(url, {"Range": "bytes=200000-200099"})
        self.assertEqual((status, body), (206, self.data[200_000:200_100]))

    def test_failed_download_ends_the_response_instead_of_hanging(self):
        final = os.path.join(self.dir, "youtube-f.webm")
        stream = Stream(final, len(self.data), complete=False)
        url = self.server.add(stream)
        with open(stream.part_path, "wb") as f:
            f.write(self.data[:1000])
        threading.Timer(0.3, lambda: setattr(stream, "error", "network down")).start()
        started = time.monotonic()
        with self.assertRaises(http.client.IncompleteRead):
            get(url)  # promised the full length, delivered 1000 bytes: the player sees a broken stream
        self.assertLess(time.monotonic() - started, 5)

    def test_old_finished_streams_are_forgotten_but_active_ones_kept(self):
        active = Stream(os.path.join(self.dir, "a.webm"), 10, complete=False)
        self.server.add(active)
        for _ in range(20):
            self.server.add(self.complete_stream())
        self.assertIn(active.token, self.server._streams)
        self.assertLessEqual(len(self.server._streams), 16)


class FakeFetcher:
    """Stands in for AudioFetcher: resolve is instant, download writes the file slowly."""

    def __init__(self, data, delay=0.02, fail=None):
        self.data, self.delay, self.fail = data, delay, fail
        self.downloads = []
        self.formats = []  # the format asked for, per session

    def session(self, dest_dir, basename, progress_hook=None, fmt=None):
        fetcher = self
        self.formats.append(fmt)

        class Session:
            def __enter__(self):
                self.dest_dir, self.basename, self.hook = dest_dir, basename, progress_hook
                return self

            def __exit__(self, *exc):
                return False

        fetcher.last_session = Session()
        return fetcher.last_session

    def resolve(self, ydl, source_id):
        final = os.path.join(ydl.dest_dir, ydl.basename + ".webm")
        return Resolved(info={}, url=None, candidates=[], final_path=final, size_bytes=len(self.data), duration_ms=1000)

    def download(self, ydl, resolved):
        self.downloads.append(resolved.final_path)
        part = resolved.final_path + ".part"
        with open(part, "wb") as f:
            for i in range(0, len(self.data), 20_000):
                ydl.hook({"status": "downloading", "downloaded_bytes": i})  # raises DownloadCancelled when cancelled
                if self.fail and i >= self.fail:
                    raise SourceError("network down")
                f.write(self.data[i:i + 20_000])
                f.flush()
                time.sleep(self.delay)
        os.replace(part, resolved.final_path)
        return resolved.final_path


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.data = os.urandom(200_000)

    def service(self, **kwargs):
        self.fetcher = FakeFetcher(self.data, **kwargs)
        svc = StreamService(self.fetcher)
        self.addCleanup(lambda: svc._server and svc._server.close())
        return svc

    def test_returns_quickly_and_streams_while_downloading(self):
        svc = self.service(delay=0.05)
        started = time.monotonic()
        result = svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)
        self.assertLess(time.monotonic() - started, 0.5, "must not wait for the download")
        self.assertFalse(result["cached"])
        self.assertTrue(result["url"].startswith("http://127.0.0.1:"))
        self.assertEqual(get(result["url"])[2], self.data)
        stream = next(iter(svc._server._streams.values()))
        self.assertTrue(stream.complete.wait(3))  # the last bytes can be read just before the rename
        self.assertTrue(os.path.isfile(os.path.join(self.dir, f"youtube-{VIDEO_ID}.webm")), "kept for next time")

    def test_songs_play_in_the_quality_set(self):
        from tunewell_source.audio import QUALITY_FORMATS
        svc = self.service()
        get(svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)["url"])
        self.assertEqual(self.fetcher.formats, [QUALITY_FORMATS["high"]])
        self.assertEqual(svc.audio_quality("low"), {"quality": "low"})
        get(svc.open_stream("zB92UBjr9UE", self.dir, "youtube-zB92UBjr9UE")["url"])
        self.assertEqual(self.fetcher.formats[-1], QUALITY_FORMATS["low"])
        with self.assertRaises(InvalidRequest):
            svc.audio_quality("ultra")

    def test_replay_uses_the_finished_file_without_downloading(self):
        svc = self.service()
        get(svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)["url"])
        self.assertTrue(next(iter(svc._server._streams.values())).complete.wait(3))
        again = svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)
        self.assertTrue(again["cached"])
        self.assertEqual(len(self.fetcher.downloads), 1)
        self.assertEqual(get(again["url"])[2], self.data)

    def test_replaying_a_track_still_downloading_shares_that_download(self):
        svc = self.service(delay=0.05)
        first = svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)
        second = svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)
        self.assertEqual(first["url"], second["url"], "same stream, not a restart")
        stream = next(iter(svc._server._streams.values()))
        self.assertFalse(stream.cancelled.is_set())
        self.assertEqual(get(second["url"])[2], self.data)
        self.assertEqual(len(self.fetcher.downloads), 1)

    def test_partial_files_are_not_mistaken_for_finished_ones(self):
        with open(os.path.join(self.dir, f"youtube-{VIDEO_ID}.webm.part"), "wb") as f:
            f.write(b"half")
        svc = self.service()
        self.assertFalse(svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)["cached"])

    def test_starting_a_new_track_cancels_the_previous_download(self):
        svc = self.service(delay=0.2)
        first = svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)
        first_stream = next(iter(svc._server._streams.values()))
        svc.open_stream("zB92UBjr9UE", self.dir, "youtube-zB92UBjr9UE")
        deadline = time.monotonic() + 3
        while first_stream.error is None and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertEqual(first_stream.error, "cancelled")
        self.assertTrue(first["url"])

    def test_download_failure_is_reported_to_the_listener(self):
        svc = self.service(fail=60_000)
        url = svc.open_stream(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)["url"]
        with self.assertRaises(http.client.IncompleteRead):
            get(url)
        stream = next(iter(svc._server._streams.values()))
        self.assertIn("network down", stream.error)

    def test_rejects_bad_input_before_touching_the_network(self):
        svc = self.service()
        for args in [("bad", self.dir, "x"), (VIDEO_ID, "relative", "x"), (VIDEO_ID, self.dir, "../x")]:
            with self.subTest(args=args), self.assertRaises(InvalidRequest):
                svc.open_stream(*args)
        self.assertIsNone(svc._server, "no port opened for a rejected request")


if __name__ == "__main__":
    unittest.main()


class SlowResolveFetcher(FakeFetcher):
    """Like FakeFetcher, but looking a song up takes a while (as on YouTube)."""

    resolve_delay = 0.3

    def resolve(self, ydl, source_id):
        time.sleep(self.resolve_delay)
        return super().resolve(ydl, source_id)


class PrefetchTests(unittest.TestCase):
    """Prefetch downloads the likely next song without ever competing with playback."""

    A, B, C = VIDEO_ID, "zB92UBjr9UE", "dQw4w9WgXcQ"

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.data = os.urandom(200_000)

    def service(self, delay=0.02):
        self.fetcher = SlowResolveFetcher(self.data, delay=delay)
        svc = StreamService(self.fetcher)
        self.addCleanup(lambda: svc._server and svc._server.close())
        return svc

    def cached(self, song_id, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if any(n.endswith(f"youtube-{song_id}.webm") for n in os.listdir(self.dir)):
                return True
            time.sleep(0.02)
        return False

    def test_prefetch_answers_at_once_and_downloads_in_the_background(self):
        svc = self.service()
        started = time.monotonic()
        self.assertEqual(svc.prefetch(self.B, self.dir, "youtube-" + self.B), {"status": "started"})
        self.assertLess(time.monotonic() - started, 0.2, "the song lookup doesn't block other requests")
        self.assertTrue(self.cached(self.B))
        played = svc.open_stream(self.B, self.dir, "youtube-" + self.B)
        self.assertTrue(played["cached"], "the next song starts from the finished file")
        self.assertEqual(len(self.fetcher.downloads), 1)

    def test_waits_for_the_song_downloading_now_then_starts(self):
        svc = self.service(delay=0.05)
        playing = svc.open_stream(self.A, self.dir, "youtube-" + self.A)
        self.assertEqual(svc.prefetch(self.B, self.dir, "youtube-" + self.B), {"status": "queued"})
        stream_a = next(iter(svc._server._streams.values()))
        self.assertFalse(stream_a.cancelled.is_set(), "the song playing keeps downloading")
        self.assertEqual(self.fetcher.downloads, [os.path.join(self.dir, f"youtube-{self.A}.webm")], "B waits")
        self.assertEqual(get(playing["url"])[2], self.data)
        self.assertTrue(self.cached(self.B), "B starts once A has finished")

    def test_playing_the_song_during_its_lookup_shares_rather_than_duplicates(self):
        svc = self.service(delay=0.05)
        svc.prefetch(self.B, self.dir, "youtube-" + self.B)  # lookup takes 0.3 s
        played = svc.open_stream(self.B, self.dir, "youtube-" + self.B)
        self.assertEqual(get(played["url"])[2], self.data)
        self.assertEqual(len(self.fetcher.downloads), 1, "one download, not two")

    def test_playing_a_different_song_cancels_the_prefetch(self):
        svc = self.service(delay=0.2)
        svc.prefetch(self.B, self.dir, "youtube-" + self.B)
        time.sleep(0.5)  # B's download is under way
        svc.open_stream(self.A, self.dir, "youtube-" + self.A)
        prefetched = [st for st in svc._server._streams.values() if self.B in st.final_path][0]
        deadline = time.monotonic() + 3
        while prefetched.error is None and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(prefetched.error, "cancelled")

    def test_a_newer_prefetch_replaces_a_queued_one(self):
        svc = self.service(delay=0.05)
        playing = svc.open_stream(self.A, self.dir, "youtube-" + self.A)
        svc.prefetch(self.B, self.dir, "youtube-" + self.B)
        svc.prefetch(self.C, self.dir, "youtube-" + self.C)  # e.g. the queue was reordered
        get(playing["url"])
        self.assertTrue(self.cached(self.C))
        time.sleep(0.3)
        self.assertFalse(any(self.B in d for d in self.fetcher.downloads), "B was replaced before it started")

    def test_prefetch_of_a_cached_or_queued_song_does_nothing_new(self):
        svc = self.service(delay=0.05)
        playing = svc.open_stream(self.A, self.dir, "youtube-" + self.A)
        svc.prefetch(self.B, self.dir, "youtube-" + self.B)
        self.assertEqual(svc.prefetch(self.B, self.dir, "youtube-" + self.B), {"status": "queued"})
        get(playing["url"])
        self.assertTrue(self.cached(self.B))
        self.assertEqual(svc.prefetch(self.B, self.dir, "youtube-" + self.B), {"status": "cached"})
        self.assertEqual(sum(self.B in d for d in self.fetcher.downloads), 1)

    def test_prefetch_validates_input_like_play(self):
        svc = self.service()
        with self.assertRaises(InvalidRequest):
            svc.prefetch("bad", self.dir, "x")


class LongSongFetcher(SlowResolveFetcher):
    """A 200-second song (its start is a small part of it)."""

    resolve_delay = 0.05

    def resolve(self, ydl, source_id):
        resolved = super().resolve(ydl, source_id)
        resolved.duration_ms = 200_000
        return resolved


class PrefetchStartTests(unittest.TestCase):
    """Android: only the next song's start is fetched ahead; the rest comes if it plays."""

    A, B = VIDEO_ID, "zB92UBjr9UE"

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.data = os.urandom(2_000_000)  # 10 kB a second over 200 s

    def service(self, delay=0.002):
        self.fetcher = LongSongFetcher(self.data, delay=delay)
        svc = StreamService(self.fetcher)
        self.addCleanup(lambda: svc._server and svc._server.close())
        return svc

    def paused_stream(self, svc, song_id, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            streams = [st for st in (svc._server._streams.values() if svc._server else []) if song_id in st.final_path]
            if streams and streams[0].paused.is_set():
                return streams[0]
            time.sleep(0.02)
        self.fail("the prefetch didn't stop at its limit")

    def test_fetches_only_about_the_first_seconds_and_stops_there(self):
        svc = self.service()
        self.assertEqual(svc.prefetch(self.B, self.dir, "youtube-" + self.B, max_seconds=30), {"status": "started"})
        stream = self.paused_stream(svc, self.B)
        time.sleep(0.3)  # and stays stopped
        limit = 35 * 10_000  # 30 s and a little more, at this song's 10 kB a second
        self.assertEqual(stream.limit, limit)
        self.assertGreaterEqual(stream.available(), limit)
        self.assertLess(stream.available(), limit + 20_000 + 1, "not the whole song")
        self.assertFalse(stream.complete.is_set())
        self.assertFalse(svc._is_busy(svc._server), "a stopped prefetch doesn't hold up offline downloads")

    def test_playing_it_starts_from_what_is_there_and_downloads_the_rest(self):
        svc = self.service()
        svc.prefetch(self.B, self.dir, "youtube-" + self.B, max_seconds=30)
        self.paused_stream(svc, self.B)
        started = time.monotonic()
        played = svc.open_stream(self.B, self.dir, "youtube-" + self.B)
        self.assertLess(time.monotonic() - started, 0.2, "no new lookup")
        self.assertEqual(get(played["url"])[2], self.data, "the whole song plays")
        self.assertEqual(len(self.fetcher.downloads), 1, "one download, carried on")

    def test_skipping_past_it_drops_it(self):
        svc = self.service()
        svc.prefetch(self.B, self.dir, "youtube-" + self.B, max_seconds=30)
        stream = self.paused_stream(svc, self.B)
        svc.open_stream(self.A, self.dir, "youtube-" + self.A)  # another song is played
        deadline = time.monotonic() + 3
        while stream.error is None and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(stream.error, "cancelled")
        self.assertFalse(any(n.endswith(f"youtube-{self.B}.webm") for n in os.listdir(self.dir)), "never finished")

    def test_without_a_limit_the_whole_song_is_fetched_as_before(self):
        svc = self.service()
        svc.prefetch(self.B, self.dir, "youtube-" + self.B)
        deadline = time.monotonic() + 10
        while not any(n.endswith(f"youtube-{self.B}.webm") for n in os.listdir(self.dir)) and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(any(n.endswith(f"youtube-{self.B}.webm") for n in os.listdir(self.dir)))

    def test_rejects_a_limit_that_is_not_a_positive_number(self):
        svc = self.service()
        for bad in (0, -5, "30", True):
            with self.subTest(bad=bad), self.assertRaises(InvalidRequest):
                svc.prefetch(self.B, self.dir, "youtube-" + self.B, max_seconds=bad)

    def test_how_much_is_the_start(self):
        self.assertEqual(_prefetch_bytes(4_000_000, 200_000, 30), 700_000)  # 35 s of 20 kB/s
        self.assertEqual(_prefetch_bytes(None, None, 30), 35 * 24_000)  # unknown: about 192 kbps
        self.assertEqual(_prefetch_bytes(100_000_000, 10_000_000, 1), MIN_PREFETCH_BYTES)  # never tiny
        self.assertIsNone(_prefetch_bytes(300_000, 20_000, 30), "a short song is fetched whole")


class DownloadQueueTests(unittest.TestCase):
    """Playlists downloaded for offline listening, without ever competing with playback."""

    A, B, C = VIDEO_ID, "zB92UBjr9UE", "dQw4w9WgXcQ"

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.data = os.urandom(200_000)

    def service(self, delay=0.02, **kwargs):
        self.fetcher = FakeFetcher(self.data, delay=delay, **kwargs)
        svc = StreamService(self.fetcher)
        self.addCleanup(lambda: svc._server and svc._server.close())
        self.addCleanup(lambda: svc.downloads("cancel"))
        svc._downloads.WAIT_SECONDS = 0.05
        return svc

    def items(self, *ids):
        return [{"source_id": i, "basename": f"youtube-{i}"} for i in ids]

    def finished(self, svc, timeout=10):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status = svc.downloads("status")
            if status["pending"] == 0:
                return status
            time.sleep(0.05)
        self.fail(f"downloads didn't finish: {svc.downloads('status')}")

    def files(self):
        return sorted(n for n in os.listdir(self.dir) if n.endswith(".webm"))

    def test_offline_downloads_are_in_the_best_quality_whatever_plays(self):
        from tunewell_source.audio import QUALITY_FORMATS
        svc = self.service()
        svc.audio_quality("low")
        svc.downloads("add", self.dir, self.items(self.A))
        self.finished(svc)
        self.assertEqual(self.fetcher.formats, [QUALITY_FORMATS["high"]])

    def test_downloads_every_song_once_skipping_ones_already_there(self):
        svc = self.service()
        with open(os.path.join(self.dir, f"youtube-{self.C}.webm"), "wb") as f:
            f.write(b"already here")
        self.assertEqual(svc.downloads("add", self.dir, self.items(self.A, self.B, self.C))["pending"], 2)
        svc.downloads("add", self.dir, self.items(self.A, self.B))  # asked twice: still once each
        self.assertEqual(self.finished(svc), {"pending": 0, "done": 2, "failed": 0})
        self.assertEqual(self.files(), sorted(f"youtube-{i}.webm" for i in (self.A, self.B, self.C)))
        self.assertEqual(len(self.fetcher.downloads), 2)

    def test_waits_for_the_song_playing_then_downloads(self):
        svc = self.service(delay=0.05)
        playing = svc.open_stream(self.A, self.dir, "youtube-" + self.A)
        svc.downloads("add", self.dir, self.items(self.B))
        time.sleep(0.2)
        self.assertEqual(self.fetcher.downloads, [os.path.join(self.dir, f"youtube-{self.A}.webm")], "B waits for A")
        self.assertEqual(get(playing["url"])[2], self.data, "the song playing is unaffected")
        self.assertEqual(self.finished(svc)["done"], 1)
        self.assertIn(f"youtube-{self.B}.webm", self.files())

    def test_playing_another_song_interrupts_and_the_download_resumes_after(self):
        svc = self.service(delay=0.1)
        svc.downloads("add", self.dir, self.items(self.B))
        deadline = time.monotonic() + 3
        while not self.fetcher.downloads and time.monotonic() < deadline:
            time.sleep(0.02)
        played = svc.open_stream(self.A, self.dir, "youtube-" + self.A)  # needs the network now
        self.assertEqual(get(played["url"])[2], self.data)
        self.assertEqual(self.finished(svc), {"pending": 0, "done": 1, "failed": 0})
        self.assertIn(f"youtube-{self.B}.webm", self.files(), "B was downloaded after all")

    def test_failures_are_counted_and_cancel_stops_the_rest(self):
        svc = self.service(fail=100_000)
        svc.downloads("add", self.dir, self.items(self.A))
        self.assertEqual(self.finished(svc)["failed"], 1)

        svc = self.service(delay=0.2)
        svc.downloads("add", self.dir, self.items(self.A, self.B, self.C))
        time.sleep(0.3)
        self.assertEqual(svc.downloads("cancel")["pending"], 1, "only the song under way is left")
        self.assertEqual(self.finished(svc)["pending"], 0)
        time.sleep(0.3)
        self.assertEqual(self.files(), [], "nothing finished after cancelling")

    def test_rejects_bad_requests(self):
        svc = self.service()
        with self.assertRaises(SourceError):
            svc.downloads("add", self.dir, [{"source_id": "../etc", "basename": "x"}])
        with self.assertRaises(SourceError):
            svc.downloads("explode")


class RealYtDlpStreamTests(unittest.TestCase):
    """Real yt-dlp downloading from a slow local server, streamed through the real StreamServer."""

    @classmethod
    def setUpClass(cls):
        import http.server

        cls.payload = os.urandom(400_000)
        payload = cls.payload

        class Slow(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                start = 0
                rng = self.headers.get("Range")
                if rng and rng.startswith("bytes="):
                    start = int(rng[6:].split("-")[0] or 0)
                self.send_response(206 if rng else 200)
                self.send_header("Content-Length", str(len(payload) - start))
                if rng:
                    self.send_header("Content-Range", f"bytes {start}-{len(payload) - 1}/{len(payload)}")
                self.end_headers()
                try:
                    for i in range(start, len(payload), 40_000):
                        self.wfile.write(payload[i:i + 40_000])
                        self.wfile.flush()
                        time.sleep(0.08)  # ~0.8 s for the whole file: slow enough to stream from
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def log_message(self, *a):
                pass

        cls.upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Slow)
        threading.Thread(target=cls.upstream.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.upstream.server_address[1]}/videoplayback?itag=251"

    @classmethod
    def tearDownClass(cls):
        cls.upstream.shutdown()

    def service(self, duration=1):
        import contextlib
        import io

        import yt_dlp

        from tunewell_source.audio import AudioFetcher

        url, size = self.url, len(self.payload)

        class OfflineYDL(yt_dlp.YoutubeDL):
            def extract_info(self, page_url, download=True, **kwargs):
                fmt = {"format_id": "251", "url": url, "ext": "webm", "acodec": "opus", "vcodec": "none",
                       "protocol": "http", "filesize": size}
                info = {"id": VIDEO_ID, "title": "t", "extractor": "youtube", "extractor_key": "Youtube",
                        "webpage_url": page_url, "formats": [fmt], "duration": duration}
                return self.process_ie_result(info, download=False)

        svc = StreamService(AudioFetcher(OfflineYDL, probe=lambda h: True))
        self.addCleanup(lambda: svc._server and svc._server.close())
        quiet = contextlib.redirect_stderr(io.StringIO())
        quiet.__enter__()
        self.addCleanup(lambda: quiet.__exit__(None, None, None))
        return svc

    def test_real_yt_dlp_stops_at_the_start_and_carries_on_when_played(self):
        svc = self.service(duration=100)  # 1 s of it is far less than the file
        d = tempfile.mkdtemp()
        svc.prefetch(VIDEO_ID, d, "youtube-" + VIDEO_ID, max_seconds=1)
        deadline = time.monotonic() + 5
        stream = None
        while time.monotonic() < deadline and not (stream and stream.paused.is_set()):
            stream = next(iter(svc._server._streams.values()), None) if svc._server else None
            time.sleep(0.02)
        self.assertTrue(stream and stream.paused.is_set(), "stopped at its limit")
        time.sleep(1.0)  # a while later
        self.assertLess(stream.available(), len(self.payload), "not the whole song")
        played = svc.open_stream(VIDEO_ID, d, "youtube-" + VIDEO_ID)
        self.assertEqual(get(played["url"])[2], self.payload, "plays whole, from the start fetched and the rest")
        self.assertTrue(stream.complete.wait(5))
        self.assertTrue(os.path.isfile(os.path.join(d, f"youtube-{VIDEO_ID}.webm")))

    def test_plays_while_real_yt_dlp_downloads(self):
        svc = self.service()
        d = tempfile.mkdtemp()
        result = svc.open_stream(VIDEO_ID, d, "youtube-" + VIDEO_ID)
        self.assertEqual(result["sizeBytes"], len(self.payload))
        started = time.monotonic()
        host = result["url"].split("//")[1].split("/")[0]
        conn = http.client.HTTPConnection(host, timeout=10)
        conn.request("GET", "/" + result["url"].split("/", 3)[3])
        resp = conn.getresponse()
        first = resp.read(1000)
        first_byte = time.monotonic() - started
        rest = resp.read()
        conn.close()
        self.assertEqual(first + rest, self.payload)
        self.assertLess(first_byte, 0.6, f"first bytes after {first_byte:.2f}s: should not wait for the whole file")
        stream = next(iter(svc._server._streams.values()))
        self.assertTrue(stream.complete.wait(5))
        self.assertTrue(os.path.isfile(os.path.join(d, f"youtube-{VIDEO_ID}.webm")))
        self.assertFalse(os.path.exists(os.path.join(d, f"youtube-{VIDEO_ID}.webm.part")))

    def test_real_yt_dlp_writes_the_readable_name_exactly_even_with_percent_and_any_script(self):
        svc = self.service()
        d = tempfile.mkdtemp()
        # "%(title)s" would be substituted and "%%" collapsed if the name weren't escaped for yt-dlp.
        name = "100%% Sure %(title)s - گل گندم [youtube-" + VIDEO_ID + "]"
        result = svc.open_stream(VIDEO_ID, d, name)
        self.assertEqual(get(result["url"])[2], self.payload)
        stream = next(iter(svc._server._streams.values()))
        self.assertTrue(stream.complete.wait(5))
        self.assertEqual(os.listdir(d), [name + ".webm"])

    def test_cancelling_really_stops_yt_dlp(self):
        svc = self.service()
        d = tempfile.mkdtemp()
        svc.open_stream(VIDEO_ID, d, "youtube-" + VIDEO_ID)
        stream = next(iter(svc._server._streams.values()))
        time.sleep(0.2)
        stream.cancelled.set()
        deadline = time.monotonic() + 3
        while stream.error is None and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertEqual(stream.error, "cancelled")
        self.assertFalse(stream.complete.is_set())
        part = os.path.join(d, f"youtube-{VIDEO_ID}.webm.part")
        self.assertTrue(os.path.isfile(part), "partial file kept so a replay can resume")
        self.assertLess(os.path.getsize(part), len(self.payload))


class ChapterTests(unittest.TestCase):
    def test_yt_dlps_chapters_in_order_and_only_two_or_more(self):
        from tunewell_source.stream import chapters_of
        info = {"chapters": [{"start_time": 39, "end_time": 90, "title": "Part two "}, {"start_time": 0, "title": "Intro"}, {"start_time": 5, "title": ""}]}
        self.assertEqual(chapters_of(info), [{"startSec": 0.0, "title": "Intro"}, {"startSec": 39.0, "title": "Part two"}])
        self.assertEqual(chapters_of({"chapters": [{"start_time": 0, "title": "Only"}]}), [])
        self.assertEqual(chapters_of({}), [])

    def test_kept_from_the_last_fetch_of_a_song(self):
        svc = StreamService(FakeFetcher(b"x"))
        self.assertEqual(svc.chapters(VIDEO_ID), {"chapters": None})
        svc._keep_chapters(VIDEO_ID, {"chapters": [{"start_time": 0, "title": "A"}, {"start_time": 60, "title": "B"}]})
        self.assertEqual([c["title"] for c in svc.chapters(VIDEO_ID)["chapters"]], ["A", "B"])
