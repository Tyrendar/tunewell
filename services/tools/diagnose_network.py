"""Network-path diagnostic for audio downloads (VPN / proxy / server reachability).

Resolves one audio stream with yt-dlp's default client, then checks:
  * proxy settings Windows and Python see (system proxy, auto-config script, WinHTTP)
  * TCP + TLS reachability of the stream server, its fallback servers, and reference
    hosts, including which local address each connection leaves from (VPN vs. normal)
  * whether the stream downloads from a fallback server

    npm run diagnose:network
"""

from __future__ import annotations

import os
import socket
import ssl
import subprocess
import sys
import time
import urllib.request
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tools.diagnose_audio import read_prefix, resolve, short, verdict  # noqa: E402

TIMEOUT = 8


def proxy_report():
    print("Proxy settings")
    print(f"  Python sees:      {urllib.request.getproxies() or 'none'}")
    for var in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"):
        if os.environ.get(var) or os.environ.get(var.lower()):
            print(f"  env {var}: {os.environ.get(var) or os.environ.get(var.lower())}")
    if os.name != "nt":
        return
    import winreg

    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        for name in ("ProxyEnable", "ProxyServer", "AutoConfigURL", "AutoDetect"):
            try:
                print(f"  Windows {name + ':':<14} {winreg.QueryValueEx(key, name)[0]}")
            except FileNotFoundError:
                pass
    except OSError as e:
        print(f"  Windows settings unreadable: {short(e)}")
    try:
        out = subprocess.run(["netsh", "winhttp", "show", "proxy"], capture_output=True, text=True, timeout=10).stdout
        line = next((l.strip() for l in out.splitlines() if "proxy" in l.lower() and ":" in l), out.strip()[:80])
        print(f"  WinHTTP:          {line}")
    except Exception as e:
        print(f"  WinHTTP: {short(e)}")


def tcp_tls(host):
    """Returns a one-line report: resolved IP, local source address, TCP time, TLS time."""
    try:
        ip = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)[0][4][0]
    except Exception as e:
        return f"DNS failed: {short(e)}"
    start = time.monotonic()
    try:
        sock = socket.create_connection((host, 443), timeout=TIMEOUT)
    except Exception as e:
        return f"{ip:<16} TCP FAIL after {time.monotonic() - start:.1f}s: {short(e)}"
    local = sock.getsockname()[0]
    tcp_ms = (time.monotonic() - start) * 1000
    try:
        ctx = ssl.create_default_context()
        start = time.monotonic()
        with ctx.wrap_socket(sock, server_hostname=host) as tls:
            tls_ms = (time.monotonic() - start) * 1000
            return f"{ip:<16} from {local:<15} TCP {tcp_ms:4.0f} ms, TLS {tls_ms:4.0f} ms  ({tls.version()})"
    except Exception as e:
        sock.close()
        return f"{ip:<16} from {local:<15} TCP {tcp_ms:4.0f} ms, TLS FAIL after {time.monotonic() - start:.1f}s: {short(e)}"


def fallback_hosts(url):
    """Alternative servers named in the stream URL (mn=primary,fallback; fvip/mvi = rr numbers)."""
    q = parse_qs(urlparse(url).query)
    nodes = (q.get("mn", [""])[0]).split(",")
    numbers = {q.get("fvip", [""])[0], q.get("mvi", [""])[0]} - {""}
    primary = urlparse(url).hostname
    hosts = []
    for node in nodes[1:]:
        for n in sorted(numbers):
            host = f"rr{n}---{node}.googlevideo.com"
            if host != primary and host not in hosts:
                hosts.append(host)
    return hosts


def main():
    video_id = sys.argv[1] if len(sys.argv) > 1 else "9RfVp-GhKfs"
    proxy_report()

    print("\nResolving stream (yt-dlp default client)...")
    try:
        ydl, fmt, _ = resolve(video_id, None, False)
    except Exception as e:
        print(f"  resolve failed: {short(e)}")
        return
    url = fmt["url"]
    primary = urlparse(url).hostname
    q = parse_qs(urlparse(url).query)
    print(f"  stream server {primary}  (YouTube sees you as ip={q.get('ip', ['?'])[0]})")
    fallbacks = fallback_hosts(url)

    print("\nReachability (which local address each connection uses; a VPN usually shows a different one)")
    for host in [primary, *fallbacks, "redirector.googlevideo.com", "music.youtube.com", "www.google.com", "www.cloudflare.com"]:
        print(f"  {host:<40} {tcp_tls(host)}")

    print("\nDownload from fallback servers")
    if not fallbacks:
        print("  (stream URL names no fallback server)")
    for host in fallbacks:
        alt = dict(fmt, url=url.replace(f"//{primary}/", f"//{host}/", 1))
        got, secs, _, error = read_prefix(ydl, alt)
        print(f"  {host:<40} {verdict(got, secs, error)}")


if __name__ == "__main__":
    main()
