"""Errors the service reports to the app. `code` is part of the protocol."""


class SourceError(Exception):
    """Unexpected failure inside the source (bad data, provider changed, ...)."""

    code = "source"


class InvalidRequest(SourceError):
    code = "invalid_request"


class NotFound(SourceError):
    """The source positively reports the track doesn't exist or can't be played.

    Only raise this when the provider says so explicitly: the app may treat
    not-found tracks as gone. Refusals, rate limits and bot checks are SourceError.
    """

    code = "not_found"


class NetworkError(SourceError):
    """The provider could not be reached (offline, DNS, timeout)."""

    code = "network"


class Blocked(SourceError):
    """The provider refused service: bot check, sign-in required, captcha, rate limit.

    Not a statement about the track. Usually temporary, or needs sign-in.
    """

    code = "blocked"
