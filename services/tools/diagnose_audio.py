"""Audio download diagnostic: which YouTube client / network path can actually stream?

For each YouTube player client (with and without forcing IPv4) it resolves the
best audio stream, then tries to read the first 512 KB with a 10s timeout.
It also tries the same URL with Windows' built-in curl and reports DNS results.
Nothing is saved to disk.

    npm run diagnose:audio            (uses "Creep" by Radiohead)
    npm run diagnose:audio -- VIDEO_ID
"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import yt_dlp  # noqa: E402
from yt_dlp.networking import Request  # noqa: E402

from tunewell_source.audio import node_runtime  # noqa: E402

PROBE_BYTES = 512 * 1024
CLIENTS = [None, "tv", "tv_simply", "android_vr", "web_safari", "mweb"]  # None = yt-dlp's default choice


class Quiet:
    def __init__(self):
        self.warnings = []

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        self.warnings.append(msg)

    def error(self, msg):
        self.warnings.append(msg)


def resolve(video_id, client, ipv4):
    logger = Quiet()
    opts = {
        "quiet": True,
        "logger": logger,
        "format": "bestaudio",
        "socket_timeout": 10,
        "js_runtimes": node_runtime(),
        "noplaylist": True,
    }
    if client:
        opts["extractor_args"] = {"youtube": {"player_client": [client]}}
    if ipv4:
        opts["source_address"] = "0.0.0.0"
    ydl = yt_dlp.YoutubeDL(opts)
    info = ydl.extract_info(f"https://music.youtube.com/watch?v={video_id}", download=False)
    fmt = (info.get("requested_formats") or [info])[0]
    return ydl, fmt, logger.warnings


def read_prefix(ydl, fmt):
    """Reads up to PROBE_BYTES; returns (bytes, seconds, first_byte_seconds, error)."""
    headers = dict(fmt.get("http_headers") or {})
    headers["Range"] = f"bytes=0-{PROBE_BYTES - 1}"
    start = time.monotonic()
    first = None
    got = 0
    try:
        with ydl.urlopen(Request(fmt["url"], headers=headers)) as resp:
            while got < PROBE_BYTES:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                if first is None:
                    first = time.monotonic() - start
                got += len(chunk)
        return got, time.monotonic() - start, first, None
    except Exception as e:  # report, don't crash: this is a diagnostic
        return got, time.monotonic() - start, first, short(e)


def curl_probe(fmt, ipv4):
    curl = shutil.which("curl")
    if not curl:
        return "curl not found"
    ua = (fmt.get("http_headers") or {}).get("User-Agent", "")
    args = [curl, "-s", "-o", os.devnull, "-r", f"0-{PROBE_BYTES - 1}", "--max-time", "15",
            "-w", "%{http_code} %{size_download} %{time_total} %{remote_ip}", "-A", ua]
    if ipv4:
        args.append("-4")
    try:
        out = subprocess.run(args + [fmt["url"]], capture_output=True, text=True, timeout=25)
        code, size, total, ip = (out.stdout.split() + ["?"] * 4)[:4]
        return f"HTTP {code}, {int(float(size)) // 1024} KB in {float(total):.1f}s via {ip}"
    except Exception as e:
        return f"curl failed: {short(e)}"


def short(e):
    text = str(e).replace("\n", " ")
    return (text[:110] + "...") if len(text) > 110 else text


def verdict(got, secs, error):
    if got >= PROBE_BYTES:
        return f"OK   {got // 1024} KB in {secs:.1f}s ({got / 1024 / max(secs, 0.01):.0f} KB/s)"
    if got:
        return f"PART {got // 1024} KB then: {error or 'stopped'}"
    return f"FAIL {error or 'no data'}"


def main():
    video_id = sys.argv[1] if len(sys.argv) > 1 else "9RfVp-GhKfs"
    print(f"yt-dlp {yt_dlp.version.__version__}, Python {sys.version.split()[0]}, JS runtime: {node_runtime() or 'none'}")
    print(f"Video: {video_id}\n")

    default_fmt = None
    for client in CLIENTS:
        for ipv4 in (False, True):
            label = f"{client or 'default':<11} {'IPv4' if ipv4 else 'auto':<4}"
            try:
                ydl, fmt, warnings = resolve(video_id, client, ipv4)
            except Exception as e:
                print(f"{label}  resolve failed: {short(e)}")
                continue
            q = parse_qs(urlparse(fmt["url"]).query)
            meta = f"fmt {fmt.get('format_id')} {fmt.get('protocol')} c={q.get('c', ['?'])[0]}"
            if fmt.get("protocol") not in ("https", "http"):
                print(f"{label}  {meta}  (not a plain HTTPS stream; skipped)")
                continue
            got, secs, first, error = read_prefix(ydl, fmt)
            print(f"{label}  {meta:<34} {verdict(got, secs, error)}")
            for w in warnings[:2]:
                print(f"{'':18}warning: {short(w)}")
            if client is None and not ipv4:
                default_fmt = fmt

    if default_fmt:
        host = urlparse(default_fmt["url"]).hostname
        print(f"\nDNS for {host}:")
        try:
            addrs = sorted({(fam.name, sa[0]) for fam, _, _, _, sa in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)})
            for fam, ip in addrs:
                print(f"  {fam:<9} {ip}")
        except Exception as e:
            print(f"  lookup failed: {short(e)}")
        print("\nSame default URL with curl (Windows' own network stack):")
        print(f"  auto: {curl_probe(default_fmt, False)}")
        print(f"  IPv4: {curl_probe(default_fmt, True)}")


if __name__ == "__main__":
    main()
