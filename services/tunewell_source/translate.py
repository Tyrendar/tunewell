"""Lyrics and subtitles translated line by line (Google Translate's free endpoint, the one
its browser extension uses), so each translation keeps its line's time.

    translate(texts, target) -> {lines: [str], language: "de" | None}

`language` is the language most of the lines were in (None when nothing was there to
translate). Lines already in `target` come back as they are.
"""

from __future__ import annotations

import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from .errors import InvalidRequest, NetworkError, SourceError

TIMEOUT_SECONDS = 10
URL = "https://clients5.google.com/translate_a/t"
_LANGUAGE = re.compile(r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$")
# One request carries this many lines / characters at most; longer subtitles take several.
BATCH_LINES = 100
BATCH_CHARS = 4500
MAX_LINES = 5000
# Batches asked for at the same time (a two-hour podcast's captions are some 25 batches).
PARALLEL = 4

Poster = Callable[..., Any]


def _post(url: str, **kwargs: Any) -> Any:
    import requests

    return requests.post(url, timeout=TIMEOUT_SECONDS, **kwargs)


class Translator:
    def __init__(self, post: Poster = _post) -> None:
        self._post = post  # injectable: tests run without the network

    def translate(self, texts: list[str], target: str) -> dict[str, Any]:
        if not isinstance(target, str) or not _LANGUAGE.match(target):
            raise InvalidRequest("not a valid language code")
        if not isinstance(texts, list) or not all(isinstance(t, str) for t in texts):
            raise InvalidRequest("texts must be a list of strings")
        if len(texts) > MAX_LINES:
            raise InvalidRequest(f"at most {MAX_LINES} lines at once")
        out = list(texts)
        found: Counter[str] = Counter()
        # Only lines with words are sent (blank ones stay blank).
        wanted = [i for i, t in enumerate(texts) if t.strip()]
        batches = _batches(wanted, texts)
        with ThreadPoolExecutor(max_workers=PARALLEL) as pool:
            answers = list(pool.map(lambda batch: self._request([texts[i] for i in batch], target), batches))
        for batch, answer in zip(batches, answers):
            for i, (text, language) in zip(batch, answer):
                out[i] = text
                if language:
                    found[language] += 1
        language = found.most_common(1)[0][0] if found else None
        return {"lines": out, "language": language}

    def _request(self, texts: list[str], target: str) -> list[tuple[str, str | None]]:
        try:
            response = self._post(
                URL,
                params={"client": "dict-chrome-ex", "sl": "auto", "tl": target},
                data=[("q", t) for t in texts],
                headers={"User-Agent": "Mozilla/5.0"},
            )
        except Exception as e:
            raise NetworkError("couldn't reach Google Translate") from e
        if response.status_code == 429:
            raise SourceError("Google Translate is busy; try again in a while")
        if response.status_code != 200:
            raise SourceError(f"Google Translate answered {response.status_code}")
        try:
            return parse(response.json(), len(texts))
        except ValueError as e:
            raise SourceError("Google Translate's answer wasn't readable") from e


def parse(data: Any, count: int) -> list[tuple[str, str | None]]:
    """One (translation, detected language) per line sent. Google answers a list per line:
    [text, language] with automatic detection, or just the text."""
    if not isinstance(data, list) or len(data) != count:
        raise ValueError("not one translation per line")
    out = []
    for item in data:
        if isinstance(item, str):
            out.append((item, None))
        elif isinstance(item, list) and item and isinstance(item[0], str):
            language = item[1] if len(item) > 1 and isinstance(item[1], str) else None
            out.append((item[0], language))
        else:
            raise ValueError("not a translation")
    return out


def _batches(indexes: list[int], texts: list[str]) -> list[list[int]]:
    batches: list[list[int]] = []
    current: list[int] = []
    size = 0
    for i in indexes:
        if current and (len(current) >= BATCH_LINES or size + len(texts[i]) > BATCH_CHARS):
            batches.append(current)
            current, size = [], 0
        current.append(i)
        size += len(texts[i])
    if current:
        batches.append(current)
    return batches
