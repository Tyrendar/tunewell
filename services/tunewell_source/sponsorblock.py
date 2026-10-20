"""SponsorBlock: parts of YouTube videos that people marked as skippable (sponsor reads,
self-promotion, "subscribe" reminders, the non-music parts of music videos).

Private by design: only the first 4 characters of the video id's SHA-256 are sent, so
SponsorBlock can't tell which video is playing; the matching video is picked out here.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Callable

from .errors import InvalidRequest, NetworkError

API = "https://sponsor.ajay.app/api/skipSegments/{prefix}"
CATEGORIES = ["sponsor", "selfpromo", "interaction", "music_offtopic"]
TIMEOUT_SECONDS = 5
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")

Getter = Callable[..., Any]


def _get(url: str, **kwargs: Any) -> Any:
    import requests

    return requests.get(url, timeout=TIMEOUT_SECONDS, **kwargs)


def segments(source_id: str, get: Getter = _get) -> list[dict[str, Any]]:
    """The video's skippable segments, in order: [{start, end, category, videoDuration}] (seconds)."""
    if not isinstance(source_id, str) or not _VIDEO_ID.match(source_id):
        raise InvalidRequest("not a valid YouTube video id")
    prefix = hashlib.sha256(source_id.encode()).hexdigest()[:4]
    try:
        response = get(
            API.format(prefix=prefix),
            params={"categories": json.dumps(CATEGORIES), "actionTypes": json.dumps(["skip"])},
            headers={"User-Agent": "Tunewell"},
        )
    except Exception as e:  # offline or SponsorBlock down: nothing is skipped
        raise NetworkError("couldn't reach SponsorBlock") from e
    if response.status_code == 404:
        return []  # no video with this prefix has segments
    if response.status_code != 200:
        raise NetworkError(f"SponsorBlock answered {response.status_code}")
    try:
        videos = response.json()
    except ValueError:
        return []
    found = []
    for video in videos if isinstance(videos, list) else []:
        if not isinstance(video, dict) or video.get("videoID") != source_id:
            continue
        for s in video.get("segments") or []:
            span = s.get("segment") if isinstance(s, dict) else None
            if (
                isinstance(span, list) and len(span) == 2 and all(isinstance(x, (int, float)) for x in span)
                and span[1] > span[0] >= 0 and s.get("category") in CATEGORIES and s.get("actionType", "skip") == "skip"
            ):
                duration = s.get("videoDuration")
                found.append({
                    "start": float(span[0]),
                    "end": float(span[1]),
                    "category": s["category"],
                    "videoDuration": float(duration) if isinstance(duration, (int, float)) and duration > 0 else None,
                })
    return sorted(found, key=lambda x: x["start"])
