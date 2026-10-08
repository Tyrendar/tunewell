"""Scripted stand-in for the source service, used by the Rust tests.

Speaks the same line-delimited JSON protocol; each method triggers one
behaviour (success, error, hang, crash, noisy output).
"""

import json
import os
import sys
import time

TRACKS = [
    {"source": "youtube", "sourceId": "1uYWYWPc9HU", "title": "Karma Police", "artist": "Radiohead",
     "album": "OK Computer", "durationMs": 262000, "artworkUrl": "https://i.example/a.jpg",
     "sourceUrl": "https://music.youtube.com/watch?v=1uYWYWPc9HU"},
    {"source": "youtube", "sourceId": "u5CVsCnxyXg", "title": "No Surprises", "artist": "Radiohead",
     "durationMs": 229000},
]


def reply(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def ok(rid, result):
    reply({"id": rid, "ok": True, "result": result})


def err(rid, code, message):
    reply({"id": rid, "ok": False, "error": {"code": code, "message": message}})


for line in sys.stdin:
    req = json.loads(line)
    rid, method, params = req["id"], req["method"], req.get("params") or {}
    if method == "ping":
        ok(rid, "pong")
    elif method == "echo":
        ok(rid, params)
    elif method == "pid":
        ok(rid, os.getpid())
    elif method == "fail":
        err(rid, params["code"], params["message"])
    elif method == "sleep":
        time.sleep(params["seconds"])
        ok(rid, "pong")
    elif method == "exit":
        sys.exit(3)
    elif method == "noise":
        print("some library chatter")
        reply({"id": rid - 1, "ok": True, "result": "stale"})
        ok(rid, "real answer")
    elif method == "search":
        q = params["query"]
        if q == "offline":
            err(rid, "network", "could not reach YouTube Music")
        elif q == "weird":
            err(rid, "something_new", "unknown code")
        elif q == "malformed":
            ok(rid, [{"title": "no source id"}])
        else:
            ok(rid, TRACKS)
    elif method == "open_stream":
        if params["source_id"] == "blocked0000":
            err(rid, "blocked", "YouTube is blocking playback: Sign in to confirm you're not a bot")
        else:
            ok(rid, {"url": "http://127.0.0.1:50000/s/AbCdEfGhIjKlMnOpQrStUvWx", "sizeBytes": 4035012,
                     "mime": "audio/webm", "cached": False, "durationMs": 238661})
    elif method == "get_track":
        if params["source_id"] == "missing0000":
            err(rid, "not_found", "track is not available (Video unavailable)")
        else:
            ok(rid, TRACKS[0])
    else:
        err(rid, "invalid_request", f"unknown method: {method}")
