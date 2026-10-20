import hashlib
import json
import unittest

from tunewell_source.errors import InvalidRequest, NetworkError
from tunewell_source.sponsorblock import CATEGORIES, segments

VIDEO = "dQw4w9WgXcQ"


class FakeResponse:
    def __init__(self, status, body=None):
        self.status_code = status
        self.body = body

    def json(self):
        return self.body


class FakeGet:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.calls = []

    def __call__(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if self.error:
            raise self.error
        return self.response


def video(video_id, *spans):
    return {"videoID": video_id, "segments": [
        {"segment": [a, b], "category": c, "actionType": "skip", "videoDuration": 212.0} for a, b, c in spans
    ]}


class SponsorBlockTests(unittest.TestCase):
    def test_only_a_hash_prefix_is_sent_and_this_videos_segments_come_back_in_order(self):
        get = FakeGet(FakeResponse(200, [
            video("someoneElse", (1, 5, "sponsor")),
            video(VIDEO, (120, 150.5, "selfpromo"), (10, 40, "sponsor")),
        ]))
        found = segments(VIDEO, get)
        url, kwargs = get.calls[0]
        self.assertTrue(url.endswith("/" + hashlib.sha256(VIDEO.encode()).hexdigest()[:4]))
        self.assertNotIn(VIDEO, url + json.dumps(kwargs))
        self.assertEqual(json.loads(kwargs["params"]["categories"]), CATEGORIES)
        self.assertEqual(found, [
            {"start": 10.0, "end": 40.0, "category": "sponsor", "videoDuration": 212.0},
            {"start": 120.0, "end": 150.5, "category": "selfpromo", "videoDuration": 212.0},
        ])

    def test_nothing_known_and_odd_answers_mean_no_segments(self):
        self.assertEqual(segments(VIDEO, FakeGet(FakeResponse(404))), [])
        odd = {"videoID": VIDEO, "segments": [{"segment": [50, 40], "category": "sponsor"}, {"segment": [1, 2], "category": "poi_highlight"}, "x"]}
        self.assertEqual(segments(VIDEO, FakeGet(FakeResponse(200, [odd]))), [])

    def test_offline_or_failing_is_a_network_error(self):
        with self.assertRaises(NetworkError):
            segments(VIDEO, FakeGet(error=OSError("offline")))
        with self.assertRaises(NetworkError):
            segments(VIDEO, FakeGet(FakeResponse(503)))
        with self.assertRaises(InvalidRequest):
            segments("../etc", FakeGet())


if __name__ == "__main__":
    unittest.main()
