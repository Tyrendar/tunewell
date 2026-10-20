import tempfile
import unittest
import urllib.error
import urllib.request

from tunewell_source.errors import NotFound, SourceError
from tunewell_source.stream import StreamServer
from tunewell_source.video import UPSTREAM_CHUNK, RemoteVideo, read_range, resolve_video

CACHE = tempfile.gettempdir()
DATA = bytes(range(256)) * 100  # 25,600 bytes


class FakeResponse:
    def __init__(self, data):
        self.data = data
        self.closed = False

    def iter_content(self, size):
        for i in range(0, len(self.data), size):
            yield self.data[i : i + size]

    def close(self):
        self.closed = True


class FakeYouTube:
    """Answers Range requests like YouTube's video servers; some servers can be down."""

    def __init__(self, data=DATA, down=()):
        self.data = data
        self.down = set(down)
        self.requests = []

    def __call__(self, url, headers):
        self.requests.append((url, headers["Range"]))
        if url in self.down:
            raise ConnectionError("unreachable")
        start, end = (int(x) for x in headers["Range"][len("bytes=") :].split("-"))
        return FakeResponse(self.data[start : end + 1])


def video(size=len(DATA), servers=("https://a.googlevideo.com/v", "https://b.googlevideo.com/v")):
    return RemoteVideo(candidates=list(servers), headers={"User-Agent": "test"}, size=size, mime="video/mp4")


class ReadRangeTests(unittest.TestCase):
    def test_reads_the_asked_bytes_in_pieces(self):
        youtube = FakeYouTube()
        self.assertEqual(b"".join(read_range(video(), 100, 5000, youtube)), DATA[100:5001])
        self.assertEqual(youtube.requests, [("https://a.googlevideo.com/v", "bytes=100-5000")])

    def test_an_open_range_stops_at_the_end_of_the_video(self):
        self.assertEqual(b"".join(read_range(video(), 25_000, None, FakeYouTube())), DATA[25_000:])

    def test_big_ranges_are_asked_for_piece_by_piece(self):
        big = bytes(3 * UPSTREAM_CHUNK // 2)
        youtube = FakeYouTube(big)
        self.assertEqual(len(b"".join(read_range(video(len(big)), 0, None, youtube))), len(big))
        self.assertEqual([r for _, r in youtube.requests], [f"bytes=0-{UPSTREAM_CHUNK - 1}", f"bytes={UPSTREAM_CHUNK}-{len(big) - 1}"])

    def test_an_unreachable_server_falls_through_to_the_next(self):
        youtube = FakeYouTube(down={"https://a.googlevideo.com/v"})
        self.assertEqual(b"".join(read_range(video(), 0, 99, youtube)), DATA[:100])
        with self.assertRaises(SourceError):
            list(read_range(video(), 0, 99, FakeYouTube(down={"https://a.googlevideo.com/v", "https://b.googlevideo.com/v"})))

    def test_stopping_early_closes_the_upstream_response(self):
        response = FakeResponse(DATA)
        chunks = read_range(video(), 0, None, lambda url, headers: response)
        next(chunks)
        chunks.close()
        self.assertTrue(response.closed)


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.server = StreamServer()
        self.addCleanup(self.server.close)

    def test_the_local_server_passes_video_ranges_through(self):
        import tunewell_source.stream as stream_module

        youtube = FakeYouTube()
        url = self.server.add_video(video())
        stream_module.read_range = lambda v, s, e: read_range(v, s, e, youtube)
        self.addCleanup(setattr, stream_module, "read_range", read_range)
        request = urllib.request.Request(url, headers={"Range": "bytes=1000-1999"})
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual((response.status, response.headers["Content-Range"], response.headers["Content-Type"]), (206, "bytes 1000-1999/25600", "video/mp4"))
            self.assertEqual(response.read(), DATA[1000:2000])

    def test_unknown_videos_are_not_served(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(f"http://127.0.0.1:{self.server.port}/v/{'x' * 32}", timeout=5)
        self.assertEqual(caught.exception.code, 404)


class FakeYdl:
    def __init__(self, info):
        self.info = info
        self.proxies = {"https": "none"}  # no reachability probes in tests

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def extract_info(self, url, download=False):
        self.url = url
        return self.info

    def prepare_filename(self, info):
        return "x.mp4"


class ResolveTests(unittest.TestCase):
    def fetcher(self, info):
        from tunewell_source.audio import AudioFetcher

        self.ydl = FakeYdl(info)
        self.options = []
        return AudioFetcher(ydl_factory=lambda options: (self.options.append(options), self.ydl)[1])

    def test_picks_the_low_resolution_video_on_youtube_itself(self):
        info = {"duration": 60, "url": "https://rr1---sn-a.googlevideo.com/v?clen=5000", "ext": "mp4", "vcodec": "avc1.4D401F",
                "width": 854, "height": 480, "format_id": "135", "http_headers": {"User-Agent": "UA"}}
        found = resolve_video(self.fetcher(info), "1uYWYWPc9HU", CACHE)
        self.assertIn("height<=480", self.options[0]["format"])
        self.assertEqual(self.ydl.url, "https://www.youtube.com/watch?v=1uYWYWPc9HU")
        self.assertEqual((found.size, found.mime, found.height, found.headers), (5000, "video/mp4", 480, {"User-Agent": "UA"}))

    def test_audio_only_answers_mean_no_video(self):
        info = {"url": "https://rr1---sn-a.googlevideo.com/a", "ext": "webm", "vcodec": "none"}
        with self.assertRaises(NotFound):
            resolve_video(self.fetcher(info), "1uYWYWPc9HU", CACHE)


if __name__ == "__main__":
    unittest.main()
