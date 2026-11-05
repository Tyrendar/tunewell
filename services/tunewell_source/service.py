"""The service's request handlers, shared by the desktop process (__main__) and the
Android app's embedded Python (bridge)."""

from __future__ import annotations

from typing import Any, Callable

from . import sponsorblock, spotify, updates
from .lyrics import Lyrics
from .metadata import Metadata
from .stream import StreamService
from .translate import Translator
from .youtube import YouTubeMusicSource
from .youtube_browse import Browse
from .youtube_channel import YouTubeChannels
from .youtube_uploads import Uploads
from .youtube_playlist import PlaylistJobs


def make_handlers() -> dict[str, Callable[..., Any]]:
    updates.activate()  # before yt-dlp is first imported (Android; no-op elsewhere)
    channels = YouTubeChannels(uploads=Uploads())
    source = YouTubeMusicSource(channels=channels)
    lyrics = Lyrics(source)
    translator = Translator()
    streams = StreamService()  # one instance: prefetches and plays share downloads
    playlists = PlaylistJobs()
    metadata = Metadata()  # one instance: its MusicBrainz rate limit is shared
    browse = Browse(lambda: source.client, source.find_artist)
    return {
        "ping": lambda: "pong",
        "search": source.search,
        "get_track": source.get_track,
        "find_artist": source.find_artist,
        "get_artist": source.get_artist,
        "get_album": source.get_album,
        "get_channel": channels.get,
        "channel_uploads": channels.more,
        "search_all": source.search_all,
        "get_playlist": source.get_playlist,
        "similar_tracks": source.similar_tracks,
        "sponsor_segments": sponsorblock.segments,
        "lyrics": lyrics.lyrics,
        "translate": translator.translate,
        "discover": source.discover,
        "browse_genres": browse.genres,
        "browse_genre": browse.genre,
        "browse_charts": browse.charts,
        "browse_podcasts": browse.podcasts,
        "browse_podcast": browse.podcast,
        "browse_artists": browse.artists,
        "spotify_read": lambda link: spotify.read(link),
        "song_loudness": source.loudness,
        "metadata_artist": metadata.artist,
        "metadata_track": metadata.track,
        "metadata_similar_tracks": metadata.similar_tracks,
        "playlist_start": lambda link: playlists.start(link),
        "playlist_status": lambda job_id: playlists.status(job_id),
        "playlist_cancel": lambda job_id: playlists.cancel(job_id),
        "open_stream": streams.open_stream,
        "prefetch": streams.prefetch,
        "open_video": streams.open_video,
        "downloads": streams.downloads,
        "audio_quality": streams.audio_quality,
        "stream_chapters": streams.chapters,
        "updates": updates.handle,
    }
