"""Line-delimited JSON protocol between the app (Rust) and this service.

Request  (one line):  {"id": 7, "method": "search", "params": {"query": "Radiohead"}}
Response (one line):  {"id": 7, "ok": true, "result": ...}
                  or  {"id": 7, "ok": false, "error": {"code": "network", "message": "..."}}

Requests are handled one at a time, in order. Output is ASCII-only JSON, so
Windows console code pages can never mangle non-English titles.
"""

from __future__ import annotations

import inspect
import json
import sys
import traceback
from typing import Any, BinaryIO, Callable

from .errors import InvalidRequest, SourceError

Handler = Callable[..., Any]


def handle_line(line: str, handlers: dict[str, Handler]) -> dict[str, Any]:
    request_id = None
    try:
        try:
            request = json.loads(line)
        except json.JSONDecodeError as e:
            raise InvalidRequest("request is not valid JSON") from e
        if not isinstance(request, dict):
            raise InvalidRequest("request must be a JSON object")

        request_id = request.get("id")
        method = request.get("method")
        params = request.get("params") or {}
        handler = handlers.get(method) if isinstance(method, str) else None
        if handler is None:
            raise InvalidRequest(f"unknown method: {method!r}")
        if not isinstance(params, dict):
            raise InvalidRequest("params must be a JSON object")
        try:
            inspect.signature(handler).bind(**params)
        except TypeError as e:
            raise InvalidRequest(f"bad params for {method}: {e}") from e

        return {"id": request_id, "ok": True, "result": handler(**params)}
    except SourceError as e:
        return _error(request_id, e.code, str(e))
    except Exception as e:  # never let one bad request kill the service
        traceback.print_exc(file=sys.stderr)
        return _error(request_id, "source", f"internal error: {type(e).__name__}")


def serve(handlers: dict[str, Handler], stdin: BinaryIO, stdout: BinaryIO) -> None:
    """Reads requests until stdin closes (the app exited or restarted us)."""
    for raw in stdin:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        response = handle_line(line, handlers)
        stdout.write((json.dumps(response, ensure_ascii=True) + "\n").encode("ascii"))
        stdout.flush()


def _error(request_id: Any, code: str, message: str) -> dict[str, Any]:
    return {"id": request_id, "ok": False, "error": {"code": code, "message": message}}
