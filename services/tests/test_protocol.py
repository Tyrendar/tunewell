"""Protocol tests: request parsing, error envelopes, and the serve loop."""

import contextlib
import io
import json
import unittest

from tunewell_source.errors import NetworkError
from tunewell_source.protocol import handle_line, serve


def search(query, limit=20):
    if query == "offline":
        raise NetworkError("could not reach YouTube Music")
    if query == "boom":
        raise RuntimeError("bug")
    return [{"title": query, "limit": limit}]


HANDLERS = {"ping": lambda: "pong", "search": search}


def call(obj):
    return handle_line(obj if isinstance(obj, str) else json.dumps(obj), HANDLERS)


class HandleLineTests(unittest.TestCase):
    def test_success_echoes_id(self):
        self.assertEqual(call({"id": 1, "method": "ping"}), {"id": 1, "ok": True, "result": "pong"})

    def test_params_are_passed(self):
        response = call({"id": 2, "method": "search", "params": {"query": "q", "limit": 3}})
        self.assertEqual(response["result"], [{"title": "q", "limit": 3}])

    def test_source_errors_keep_their_code(self):
        response = call({"id": 3, "method": "search", "params": {"query": "offline"}})
        self.assertEqual(response["error"]["code"], "network")
        self.assertEqual(response["id"], 3)

    def test_unexpected_exception_is_contained(self):
        with contextlib.redirect_stderr(io.StringIO()):  # the traceback is expected here
            response = call({"id": 4, "method": "search", "params": {"query": "boom"}})
        self.assertEqual((response["ok"], response["error"]["code"]), (False, "source"))

    def test_malformed_requests_are_invalid(self):
        cases = [
            "not json",
            "[1, 2]",
            {"id": 5, "method": "nope"},
            {"id": 5},
            {"id": 5, "method": "search", "params": []},
            {"id": 5, "method": "search", "params": {"wrong": 1}},
            {"id": 5, "method": "search", "params": {}},  # missing required query
        ]
        for case in cases:
            with self.subTest(case=case):
                self.assertEqual(call(case)["error"]["code"], "invalid_request")


class ServeTests(unittest.TestCase):
    def test_processes_lines_in_order_and_writes_ascii(self):
        requests_ = [
            {"id": 1, "method": "ping"},
            {"id": 2, "method": "search", "params": {"query": "Sigur Rós"}},
        ]
        stdin = io.BytesIO(b"\n".join(json.dumps(r).encode() for r in requests_) + b"\n\n")
        stdout = io.BytesIO()
        serve(HANDLERS, stdin, stdout)

        raw = stdout.getvalue()
        raw.decode("ascii")  # raises if any non-ASCII byte was written
        lines = [json.loads(l) for l in raw.splitlines()]
        self.assertEqual([l["id"] for l in lines], [1, 2])
        self.assertEqual(lines[1]["result"][0]["title"], "Sigur Rós")

    def test_invalid_utf8_does_not_crash(self):
        stdout = io.BytesIO()
        serve(HANDLERS, io.BytesIO(b'{"id": 1, "method": "ping"}\xff\n'), stdout)
        self.assertEqual(json.loads(stdout.getvalue())["error"]["code"], "invalid_request")


if __name__ == "__main__":
    unittest.main()
