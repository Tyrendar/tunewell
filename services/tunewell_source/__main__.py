"""Entry point.

    python -m tunewell_source                  protocol mode (started by the app)
    python -m tunewell_source search QUERY     try a search by hand
    python -m tunewell_source track VIDEO_ID   look up one track by hand
"""

from __future__ import annotations

import sys

from .errors import SourceError
from .protocol import serve
from .service import make_handlers
from .youtube import YouTubeMusicSource


def main(argv: list[str]) -> int:
    if not argv:
        # Keep the real stdout for protocol messages only; anything a library
        # prints goes to stderr instead of corrupting the stream.
        protocol_out = sys.stdout.buffer
        sys.stdout = sys.stderr
        serve(make_handlers(), sys.stdin.buffer, protocol_out)
        return 0

    source = YouTubeMusicSource()
    command, *rest = argv
    try:
        if command == "search" and rest:
            print_tracks(source.search(" ".join(rest)))
        elif command == "track" and len(rest) == 1:
            print_tracks([source.get_track(rest[0])])
        else:
            print(__doc__)
            return 2
    except SourceError as e:
        print(f"error [{e.code}]: {e}", file=sys.stderr)
        return 1
    return 0


def print_tracks(tracks: list[dict]) -> None:
    if not tracks:
        print("No results.")
    for t in tracks:
        ms = t["durationMs"]
        length = f"{ms // 60000}:{ms // 1000 % 60:02d}" if ms else "?:??"
        print(f"{t['title'][:44]:<44}  {(t['artist'] or '-')[:26]:<26}  {length:>6}  {t['sourceId']}")
        print(f"    album: {t['album'] or '-'}    art: {'yes' if t['artworkUrl'] else 'no'}    {t['sourceUrl']}")


if __name__ == "__main__":
    # Make Windows consoles print non-ASCII titles instead of crashing.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    sys.exit(main(sys.argv[1:]))
