"""Routes yt-dlp's messages to stderr (stdout carries the protocol)."""

import sys


class YtDlpLogger:
    def debug(self, msg: str) -> None:
        # yt-dlp sends both debug and info here; info lines lack the [debug] prefix.
        if not msg.startswith("[debug]"):
            self.info(msg)

    def info(self, msg: str) -> None:
        pass  # progress chatter: too noisy for the app log

    def warning(self, msg: str) -> None:
        print(f"yt-dlp warning: {msg}", file=sys.stderr)

    def error(self, msg: str) -> None:
        print(f"yt-dlp error: {msg}", file=sys.stderr)
