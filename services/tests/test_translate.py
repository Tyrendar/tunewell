import json
import os
import unittest
from pathlib import Path

from tunewell_source import translate as t
from tunewell_source.errors import InvalidRequest, NetworkError, SourceError
from tunewell_source.translate import Translator, parse

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
WORDS = {"Ich bin müde": "I'm tired", "Komm zurück": "Come back", "Hello": "Hello"}


class FakeResponse:
    def __init__(self, status, body=None):
        self.status_code = status
        self.body = body

    def json(self):
        if self.body is None:
            raise ValueError("not json")
        return self.body


class FakeGoogle:
    def __init__(self, status=200, error=None):
        self.status = status
        self.error = error
        self.requests = []

    def __call__(self, url, params, data, headers):
        texts = [q for _, q in data]
        self.requests.append((params["tl"], texts))
        if self.error:
            raise self.error
        if self.status != 200:
            return FakeResponse(self.status)
        return FakeResponse(200, [[WORDS.get(q, q.upper()), "en" if q == "Hello" else "de"] for q in texts])


class TranslateTest(unittest.TestCase):
    def test_each_line_keeps_its_place_and_blank_lines_stay_blank(self):
        google = FakeGoogle()
        out = Translator(google).translate(["Ich bin müde", "", "  ", "Komm zurück"], "en")
        self.assertEqual(out, {"lines": ["I'm tired", "", "  ", "Come back"], "language": "de"})
        self.assertEqual(google.requests, [("en", ["Ich bin müde", "Komm zurück"])])

    def test_the_language_is_the_one_most_lines_are_in(self):
        out = Translator(FakeGoogle()).translate(["Hello", "Ich bin müde", "Komm zurück"], "fr")
        self.assertEqual(out["language"], "de")

    def test_nothing_to_translate_asks_nothing(self):
        google = FakeGoogle()
        self.assertEqual(Translator(google).translate(["", " "], "en"), {"lines": ["", " "], "language": None})
        self.assertEqual(google.requests, [])

    def test_long_subtitles_go_in_several_requests(self):
        google = FakeGoogle()
        lines = [f"line {i}" for i in range(t.BATCH_LINES * 2 + 5)]
        out = Translator(google).translate(lines, "en")
        self.assertEqual(len(google.requests), 3)
        self.assertEqual(out["lines"][-1], lines[-1].upper())

    def test_a_batch_stays_under_the_character_limit(self):
        google = FakeGoogle()
        Translator(google).translate(["x" * 2000] * 5, "en")
        self.assertEqual(sorted(len(texts) for _, texts in google.requests), [1, 2, 2])  # sent side by side: any order

    def test_problems_are_named(self):
        with self.assertRaises(NetworkError):
            Translator(FakeGoogle(error=OSError("down"))).translate(["a"], "en")
        with self.assertRaisesRegex(SourceError, "busy"):
            Translator(FakeGoogle(status=429)).translate(["a"], "en")
        with self.assertRaisesRegex(SourceError, "503"):
            Translator(FakeGoogle(status=503)).translate(["a"], "en")

    def test_requests_are_checked(self):
        for texts, target in [(["a"], "english!"), (["a"], ""), ("a", "en"), ([1], "en")]:
            with self.assertRaises(InvalidRequest):
                Translator(FakeGoogle()).translate(texts, target)
        Translator(FakeGoogle()).translate(["a"], "zh-CN")  # region codes are fine

    def test_parse_reads_both_answer_shapes(self):
        self.assertEqual(parse([["Hi", "de"], "Bye"], 2), [("Hi", "de"), ("Bye", None)])
        with self.assertRaises(ValueError):
            parse([["Hi", "de"]], 2)
        with self.assertRaises(ValueError):
            parse([[3]], 1)

    def test_contract(self):
        output = Translator(FakeGoogle()).translate(["Ich bin müde", "", "Komm zurück"], "en")
        path = CONTRACTS / "translation.json"
        if os.environ.get("UPDATE_CONTRACTS"):
            path.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.assertEqual(output, json.loads(path.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
