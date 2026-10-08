"""The Android bridge answers request lines exactly like the desktop protocol."""

import json
import unittest
from unittest import mock

from tunewell_source import bridge


class BridgeTests(unittest.TestCase):
    def setUp(self):
        bridge._handlers = None
        self.addCleanup(setattr, bridge, "_handlers", None)

    def test_handles_request_lines_and_builds_handlers_once(self):
        handlers = {"ping": lambda: "pong", "echo": lambda text: text}
        with mock.patch("tunewell_source.service.make_handlers", return_value=handlers) as make:
            pong = json.loads(bridge.handle('{"id": 1, "method": "ping"}'))
            echo = json.loads(bridge.handle('{"id": 2, "method": "echo", "params": {"text": "Sigur R\\u00f3s"}}'))
        self.assertEqual(pong, {"id": 1, "ok": True, "result": "pong"})
        self.assertEqual(echo["result"], "Sigur Rós")
        make.assert_called_once()

    def test_errors_come_back_as_protocol_errors(self):
        with mock.patch("tunewell_source.service.make_handlers", return_value={}):
            answer = json.loads(bridge.handle('{"id": 3, "method": "nope"}'))
        self.assertEqual(answer["id"], 3)
        self.assertFalse(answer["ok"])
        self.assertEqual(answer["error"]["code"], "invalid_request")

    def test_android_runtime_is_quickjs_when_the_app_provides_it(self):
        from tunewell_source.audio import node_runtime

        with mock.patch.dict("os.environ", {"TUNEWELL_QJS": "/apk/lib/libqjs.so"}):
            self.assertEqual(node_runtime(), {"quickjs": {"path": "/apk/lib/libqjs.so"}})


if __name__ == "__main__":
    unittest.main()
