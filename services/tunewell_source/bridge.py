"""Android: the service embedded in the app instead of a child process.

The app's Kotlin plugin calls handle() with the same request lines the desktop app
writes to the process's stdin, and gets back the same response lines. Requests may
arrive from several threads (search while a song downloads), as with the desktop's
two processes.
"""

from __future__ import annotations

import json
import sys
import threading
import time
from typing import Any, Callable

from .protocol import handle_line

_handlers: dict[str, Callable[..., Any]] | None = None
_setup = threading.Lock()


def handle(line: str) -> str:
    global _handlers
    with _setup:
        if _handlers is None:
            from .service import make_handlers

            _handlers = make_handlers()  # also picks the yt-dlp version (updates.activate)
            threading.Thread(target=_preload_ytdlp, name="preload-yt-dlp", daemon=True).start()
    return json.dumps(handle_line(line, _handlers), ensure_ascii=True)


def _preload_ytdlp() -> None:
    """yt-dlp takes a few seconds to import on a phone; do it now, not when the first song
    is tapped (the app imports it where it's used, so that import is then instant)."""
    started = time.monotonic()
    try:
        from yt_dlp import YoutubeDL  # noqa: F401

        print(f"bridge: yt-dlp loaded in {time.monotonic() - started:.1f}s", file=sys.stderr)
    except Exception as e:  # the first song will report it properly
        print(f"bridge: preloading yt-dlp failed: {e!r}", file=sys.stderr)
