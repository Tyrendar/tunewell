"""Audio fetcher tests. A fake YoutubeDL writes files locally; errors use real yt-dlp exception classes."""

import contextlib
import io
import os
import sys
import tempfile
import unittest

from yt_dlp.networking.common import Response
from yt_dlp.networking.exceptions import HTTPError, TransportError
from yt_dlp.utils import DownloadError, ExtractorError, GeoRestrictedError

from tunewell_source import audio
from tunewell_source.audio import FAST_CLIENTS, FORMAT, AudioFetcher, candidate_urls, classify, order_by_reachability, repoint
from tunewell_source.errors import Blocked, InvalidRequest, NetworkError, NotFound, SourceError

VIDEO_ID = "rU9wbh7xWhY"


PRIMARY = "https://rr3---sn-primary1.googlevideo.com/videoplayback?mn=sn-primary1%2Csn-backup22&mvi=3&fvip=4&itag=251"
BACKUP3 = PRIMARY.replace("rr3---sn-primary1", "rr3---sn-backup22")
BACKUP4 = PRIMARY.replace("rr3---sn-primary1", "rr4---sn-backup22")


class FakeYDL:
    """Mimics YoutubeDL's two-phase use: extract_info(download=False), then process_ie_result.
    `failing_hosts` simulate servers that stall during the download."""

    def __init__(self, options, ext="webm", content=b"OggS fake opus", error=None, failing_hosts=(), proxies=None,
                 fast_error=None, fast_protocol="https"):
        self.options, self.ext, self.content, self.error = options, ext, content, error
        self.params = options
        # How the fast client (visionos) answers, and which clients each request asked.
        self.fast_error, self.fast_protocol, self.clients = fast_error, fast_protocol, []
        self.failing_hosts = set(failing_hosts)
        self.proxies = proxies or {}
        self.urls, self.downloaded_from = [], []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def extract_info(self, url, download):
        assert download is False, "the fetcher resolves first, then downloads"
        self.urls.append(url)
        clients = self.params.get("extractor_args", {}).get("youtube", {}).get("player_client")
        self.clients.append(clients)
        fast = clients == FAST_CLIENTS
        if self.error:
            raise self.error
        if fast and self.fast_error:
            raise self.fast_error
        formats = [{"format_id": "251", "url": PRIMARY, "ext": self.ext}, {"format_id": "140", "url": PRIMARY + "&itag=140"}]
        return {"id": VIDEO_ID, "ext": self.ext, "acodec": "opus", "duration": 263, "url": PRIMARY, "format_id": "251",
                "formats": formats, "protocol": self.fast_protocol if fast else "https"}

    def prepare_filename(self, info):
        return self.options["outtmpl"]["default"].replace("%(ext)s", info.get("ext") or self.ext)

    def process_ie_result(self, info, download):
        url = info["url"]
        self.downloaded_from.append(url)
        host = url.split("/")[2]
        if host in self.failing_hosts:
            raise DownloadError(f"ERROR: [download] Got error: HTTPSConnectionPool(host='{host}', port=443): "
                                "Read timed out. (read timeout=10.0). Giving up after 2 retries")
        path = self.options["outtmpl"]["default"].replace("%(ext)s", self.ext)
        with open(path, "wb") as f:
            f.write(self.content)
        return {**info, "requested_downloads": [{"filepath": path}]}


def wrapped(inner):
    """How yt-dlp surfaces failures from extract_info: DownloadError around the real cause."""
    return DownloadError(f"ERROR: {inner}", exc_info=(type(inner), inner, None))


def http_error(status):
    return HTTPError(Response(io.BytesIO(b""), "https://rr1---sn.googlevideo.com/x", {}, status=status))


class FetchTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.made = []

    def fetcher(self, reachable=lambda host: True, **fake_kwargs):
        self.probed = []

        def probe(host):
            self.probed.append(host)
            return reachable(host)

        def factory(options):
            ydl = FakeYDL(options, **fake_kwargs)
            self.made.append(ydl)
            return ydl
        return AudioFetcher(factory, probe=probe)

    def test_downloads_and_reports_file(self):
        result = self.fetcher().fetch_audio(VIDEO_ID, self.dir, "youtube-" + VIDEO_ID)
        self.assertEqual(result["path"], os.path.join(self.dir, f"youtube-{VIDEO_ID}.webm"))
        self.assertEqual((result["format"], result["codec"], result["durationMs"]), ("webm", "opus", 263_000))
        self.assertEqual(result["sizeBytes"], len(b"OggS fake opus"))
        self.assertEqual(self.made[0].urls, [f"https://music.youtube.com/watch?v={VIDEO_ID}"])

    def test_options_ask_for_audio_only_into_the_destination(self):
        self.fetcher().fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        options = self.made[0].options
        self.assertEqual(options["format"], FORMAT)
        self.assertTrue(options["outtmpl"]["default"].startswith(self.dir))
        self.assertTrue(options["noplaylist"])
        self.assertNotIn("postprocessors", options, "no FFmpeg conversion")
        self.assertNotIn("cookiefile", options, "never uses cookies unless opted in")
        self.assertNotIn("cookiesfrombrowser", options)

    def test_asks_the_fast_client_only_when_it_works(self):
        self.fetcher().fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(self.made[0].clients, [FAST_CLIENTS])

    def test_falls_back_to_the_usual_clients(self):
        for kwargs in [
            {"fast_error": wrapped(ExtractorError("[youtube] x: This video is unavailable", expected=True))},
            {"fast_protocol": "m3u8_native"},  # segments only: no size, so no playing while downloading
        ]:
            with self.subTest(kwargs=kwargs):
                self.made = []
                result = self.fetcher(**kwargs).fetch_audio(VIDEO_ID, self.dir, "youtube-x")
                self.assertEqual(self.made[0].clients, [FAST_CLIENTS, None])
                self.assertTrue(os.path.isfile(result["path"]))

    def test_empty_download_is_an_error(self):
        with self.assertRaises(SourceError):
            self.fetcher(content=b"").fetch_audio(VIDEO_ID, self.dir, "youtube-x")

    def test_rejects_bad_input_before_downloading(self):
        f = self.fetcher()
        for args in [
            ("bad", self.dir, "x"),
            (VIDEO_ID, "relative/dir", "x"),
            (VIDEO_ID, self.dir, "../escape"),
            (VIDEO_ID, self.dir, "a/b"),
            (VIDEO_ID, self.dir, ".hidden"),
            (VIDEO_ID, self.dir, ""),
        ]:
            with self.subTest(args=args), self.assertRaises(InvalidRequest):
                f.fetch_audio(*args)
        self.assertEqual(self.made, [])

    def test_uses_primary_server_when_it_is_reachable(self):
        self.fetcher().fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(self.made[0].downloaded_from, [PRIMARY])
        self.assertEqual(sorted(self.probed), sorted({"rr3---sn-primary1.googlevideo.com",
                                                      "rr3---sn-backup22.googlevideo.com",
                                                      "rr4---sn-backup22.googlevideo.com"}))

    def test_skips_a_primary_server_that_fails_the_probe(self):
        # The situation seen behind a VPN: primary accepts TCP but never finishes TLS.
        f = self.fetcher(reachable=lambda host: "primary" not in host)
        result = f.fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(self.made[0].downloaded_from, [BACKUP3])
        self.assertTrue(os.path.isfile(result["path"]))

    def test_moves_on_when_a_server_stalls_mid_download(self):
        f = self.fetcher(failing_hosts={"rr3---sn-primary1.googlevideo.com", "rr3---sn-backup22.googlevideo.com"})
        f.fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(self.made[0].downloaded_from, [PRIMARY, BACKUP3, BACKUP4])

    def test_all_servers_failing_is_a_network_error(self):
        hosts = {"rr3---sn-primary1.googlevideo.com", "rr3---sn-backup22.googlevideo.com", "rr4---sn-backup22.googlevideo.com"}
        with self.assertRaises(NetworkError):
            self.fetcher(failing_hosts=hosts).fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(len(self.made[0].downloaded_from), 3)

    def test_non_network_failures_do_not_try_other_servers(self):
        class Refusing(FakeYDL):
            def process_ie_result(self, info, download):
                self.downloaded_from.append(info["url"])
                raise DownloadError("ERROR: unable to download video data: HTTP Error 403: Forbidden",
                                    exc_info=(HTTPError, http_error(403), None))
        f = AudioFetcher(lambda o: self.made.append(Refusing(o)) or self.made[-1], probe=lambda h: True)
        with self.assertRaises(Blocked):
            f.fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(len(self.made[0].downloaded_from), 1)

    def test_with_a_proxy_servers_are_not_probed_directly(self):
        f = self.fetcher(proxies={"all": "http://127.0.0.1:8080"}, failing_hosts={"rr3---sn-primary1.googlevideo.com"})
        f.fetch_audio(VIDEO_ID, self.dir, "youtube-x")
        self.assertEqual(self.probed, [], "a raw probe would bypass the proxy")
        self.assertEqual(self.made[0].downloaded_from, [PRIMARY, BACKUP3])

    def test_errors_are_classified(self):
        error = wrapped(ExtractorError("Video unavailable", expected=True))
        with self.assertRaises(NotFound):
            self.fetcher(error=error).fetch_audio(VIDEO_ID, self.dir, "youtube-x")


class NamingTests(unittest.TestCase):
    def test_file_key_reads_new_and_old_names(self):
        from tunewell_source.audio import file_key
        self.assertEqual(file_key("Karma Police - Radiohead [youtube-nbCOAPR33ME]"), "youtube-nbCOAPR33ME")
        self.assertEqual(file_key("Song [Live] - Band [youtube-abc]"), "youtube-abc")
        self.assertEqual(file_key("youtube-abc"), "youtube-abc")
        for not_a_song in ["Song [Live]", "notes", "Song [youtube abc]"]:
            self.assertIsNone(file_key(not_a_song), not_a_song)

    def test_find_complete_matches_the_song_whatever_its_current_name(self):
        from tunewell_source.audio import find_complete
        d = tempfile.mkdtemp()
        for name in ["Old Title - Band [youtube-abcdefghijk].webm", "Other [youtube-zzzzzzzzzzz].webm"]:
            with open(os.path.join(d, name), "wb") as f:
                f.write(b"audio")
        with open(os.path.join(d, "youtube-legacyid000.m4a"), "wb") as f:
            f.write(b"audio")
        with open(os.path.join(d, "Half [youtube-partialxxxx].webm.part"), "wb") as f:
            f.write(b"au")
        found = find_complete(d, "New Title - Band [youtube-abcdefghijk]")
        self.assertTrue(found.endswith("Old Title - Band [youtube-abcdefghijk].webm"))
        self.assertTrue(find_complete(d, "Some Name [youtube-legacyid000]").endswith("youtube-legacyid000.m4a"))
        self.assertIsNone(find_complete(d, "Half [youtube-partialxxxx]"), "partial downloads don't count")
        self.assertIsNone(find_complete(d, "Missing [youtube-nothinghere]"))

    def test_validation_accepts_readable_names_and_rejects_unsafe_ones(self):
        from tunewell_source.audio import validate
        d = tempfile.mkdtemp()
        validate(VIDEO_ID, d, "گل گندم - شجریان [youtube-rU9wbh7xWhY]")
        validate(VIDEO_ID, d, "100% Pure Love - Crystal Waters [youtube-rU9wbh7xWhY]")
        for bad in ["Song", "a/b [youtube-x]", "a\\b [youtube-x]", "What? [youtube-x]", " lead [youtube-x]",
                    ".hidden [youtube-x]", "x" * 201 + " [youtube-x]", "tab\there [youtube-x]"]:
            with self.subTest(bad=bad), self.assertRaises(InvalidRequest):
                validate(VIDEO_ID, d, bad)


class ServerSelectionTests(unittest.TestCase):
    def test_candidates_from_a_real_stream_url(self):
        # Parameters copied from a real URL seen on Windows behind a VPN.
        url = ("https://rr3---sn-g5njvh-n8vl.googlevideo.com/videoplayback?expire=1&mn=sn-g5njvh-n8vl%2Csn-5goeen7y"
               "&mvi=3&fvip=4&itag=251")
        hosts = [u.split("/")[2] for u in candidate_urls(url)]
        self.assertEqual(hosts, ["rr3---sn-g5njvh-n8vl.googlevideo.com", "rr3---sn-5goeen7y.googlevideo.com",
                                 "rr4---sn-5goeen7y.googlevideo.com"])
        self.assertTrue(all("expire=1" in u and "itag=251" in u for u in candidate_urls(url)), "query is untouched")

    def test_non_youtube_or_bare_urls_have_no_alternatives(self):
        self.assertEqual(candidate_urls("https://example.com/a.webm"), ["https://example.com/a.webm"])
        bare = "https://rr1---sn-abc.googlevideo.com/videoplayback?itag=251"
        self.assertEqual(candidate_urls(bare), [bare])

    def test_reachable_servers_come_first_in_order(self):
        urls = ["https://a/x", "https://b/x", "https://c/x"]
        self.assertEqual(order_by_reachability(urls, lambda h: h != "a"), ["https://b/x", "https://c/x", "https://a/x"])
        self.assertEqual(order_by_reachability(urls, lambda h: False), urls, "nothing reachable: keep order")

    def test_a_reachable_primary_does_not_wait_for_the_other_probes(self):
        import threading
        release = threading.Event()

        def probe(host):
            if host != "a":
                release.wait(5)  # a slow fallback server
            return True

        urls = ["https://a/x", "https://b/x"]
        try:
            self.assertEqual(order_by_reachability(urls, probe), urls)
            self.assertFalse(release.is_set(), "returned before the slow probe finished")
        finally:
            release.set()

    def test_repoint_matches_host_and_port_together(self):
        info = {"url": "http://h:1/v", "formats": [{"url": "http://h:1/v"}, {"url": "http://h:2/v"}]}
        moved = repoint(info, "http://h:1/v", "http://g:3/v")
        self.assertEqual([f["url"] for f in moved["formats"]], ["http://g:3/v", "http://h:2/v"])

    def test_repoint_moves_only_formats_on_the_old_server_and_copies(self):
        info = {"url": "https://old/v?a", "formats": [{"url": "https://old/v?a"}, {"url": "https://other/v?b"}]}
        moved = repoint(info, "https://old/v?a", "https://new/v?a")
        self.assertEqual([f["url"] for f in moved["formats"]], ["https://new/v?a", "https://other/v?b"])
        self.assertEqual(moved["url"], "https://new/v?a")
        self.assertEqual(info["url"], "https://old/v?a", "original untouched")


class RealYtDlpFallbackTests(unittest.TestCase):
    """Real yt-dlp download machinery against local servers: one dead, one serving audio bytes."""

    @classmethod
    def setUpClass(cls):
        import http.server
        import threading

        cls.payload = os.urandom(300_000)
        payload = cls.payload

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "audio/webm")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.live = f"http://localhost:{cls.server.server_address[1]}/videoplayback?itag=251"
        cls.dead = "http://127.0.0.1:1/videoplayback?itag=251"  # nothing listens on port 1

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def fetch(self, probe):
        import yt_dlp

        dead, live = self.dead, self.live

        class OfflineYDL(yt_dlp.YoutubeDL):
            def extract_info(self, url, download=True, **kwargs):  # skip YouTube; hand over a resolved stream
                formats = [{"format_id": "251", "url": dead, "ext": "webm", "acodec": "opus", "vcodec": "none",
                            "protocol": "http"}]
                info = {"id": VIDEO_ID, "title": "t", "extractor": "youtube", "extractor_key": "Youtube",
                        "webpage_url": url, "formats": formats, "duration": 1}
                return self.process_ie_result(info, download=False)

        original = audio.candidate_urls
        audio.candidate_urls = lambda url: [url, live] if url == dead else [url]
        try:
            directory = tempfile.mkdtemp()
            with contextlib.redirect_stderr(io.StringIO()):
                return AudioFetcher(OfflineYDL, probe=probe).fetch_audio(VIDEO_ID, directory, "youtube-x")
        finally:
            audio.candidate_urls = original

    def test_probe_failure_switches_server_before_downloading(self):
        probed = []
        result = self.fetch(probe=lambda host: probed.append(host) or host != "127.0.0.1")
        self.assertEqual(sorted(probed), ["127.0.0.1", "localhost"])
        with open(result["path"], "rb") as f:
            self.assertEqual(f.read(), self.payload)

    def test_real_connection_failure_falls_through_to_the_next_server(self):
        # Probe claims everything is fine; the dead server then really refuses, and yt-dlp's
        # own error must be classified as network so the fetcher moves on.
        result = self.fetch(probe=lambda host: True)
        with open(result["path"], "rb") as f:
            self.assertEqual(f.read(), self.payload)


class ClassifyTests(unittest.TestCase):
    def assert_code(self, error, expected_type):
        result = classify(error)
        self.assertIs(type(result), expected_type, f"{error!r} -> {result!r}")
        return result

    def test_bot_check_is_blocked_not_not_found(self):
        msg = "Sign in to confirm you\u2019re not a bot. Use --cookies-from-browser or --cookies for the authentication."
        result = self.assert_code(wrapped(ExtractorError(msg, expected=True, video_id=VIDEO_ID)), Blocked)
        self.assertIn("not a bot", str(result))

    def test_age_gate_rate_limit_and_captcha_are_blocked(self):
        for msg in [
            "Sign in to confirm your age. This video may be inappropriate for some users.",
            "This content isn't available, try again later. The current session has been rate-limited by YouTube",
            "Video unavailable. YouTube is requiring a captcha challenge before playback",
        ]:
            with self.subTest(msg=msg):
                self.assert_code(wrapped(ExtractorError(msg, expected=True)), Blocked)

    def test_http_403_and_429_are_blocked(self):
        self.assert_code(wrapped(http_error(403)), Blocked)
        self.assert_code(DownloadError("ERROR: unable to download", exc_info=(HTTPError, http_error(429), None)), Blocked)

    def test_explicit_unavailability_is_not_found(self):
        for msg in [
            "Video unavailable",
            "This video is unavailable",  # seen on Windows for a nonexistent id
            "This video is not available",
            "Private video. Sign in if you've been granted access to this video",  # says "sign in", but it's about the track
            "This video has been removed by the uploader",
            "This video is no longer available because the YouTube account associated with this video has been terminated.",
            "This video is DRM protected",
        ]:
            with self.subTest(msg=msg):
                self.assert_code(wrapped(ExtractorError(msg, expected=True)), NotFound)

    def test_other_sign_in_requirements_are_blocked(self):
        self.assert_code(wrapped(ExtractorError("Join this channel to get access. Sign in to continue", expected=True)), Blocked)

    def test_geo_restriction_is_not_found(self):
        self.assert_code(wrapped(GeoRestrictedError("The uploader has not made this video available in your country")), NotFound)

    def test_network_failures(self):
        transport = TransportError(cause=OSError("Name or service not known"))
        self.assert_code(wrapped(ExtractorError("Unable to download API page", cause=transport)), NetworkError)
        self.assert_code(TimeoutError("timed out"), NetworkError)

    def test_download_timeout_reported_as_text_is_network(self):
        # Regression: exact shape seen on Windows. yt-dlp flattens the exception to text.
        msg = ("ERROR: \r[download] Got error: HTTPSConnectionPool(host='rr3---sn-g5njvh-n8vl.googlevideo.com', "
               "port=443): Read timed out. (read timeout=15.0). Giving up after 3 retries")
        result = self.assert_code(DownloadError(msg), NetworkError)
        self.assertIn("Read timed out", str(result))
        self.assert_code(DownloadError("ERROR: [download] Got error: [Errno 104] Connection reset by peer"), NetworkError)

    def test_options_avoid_conflicting_paths(self):
        from tunewell_source.audio import build_options
        self.assertNotIn("paths", build_options("/tmp/x", "youtube-x"))

    def test_unknown_failures_are_source_errors(self):
        self.assert_code(wrapped(ExtractorError("Unable to extract yt initial data; please report this issue")), SourceError)
        self.assert_code(RuntimeError("bug"), SourceError)

    def test_messages_are_short_and_drop_yt_dlp_prefixes(self):
        result = classify(wrapped(ExtractorError("Video unavailable", expected=True, video_id=VIDEO_ID)))
        self.assertNotIn("ERROR:", str(result))
        self.assertNotIn(VIDEO_ID, str(result))
        self.assertLess(len(str(result)), 400)


if __name__ == "__main__":
    unittest.main()
