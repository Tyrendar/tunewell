-- 0013: music metadata from MusicBrainz and Last.fm, and your own corrections: what artists
-- and songs are (genres, scenes, moods, eras), similar artists, release years.
-- Keyed by the app's normalized artist name, and by song (source:source_id), not by library
-- rows: artists named alike share one record, and artists you've never played (similar to
-- ones you have) can be described too. Nothing here changes how the library works.

CREATE TABLE meta_artists (
    artist_key  TEXT PRIMARY KEY,           -- normalized name (as the app compares artists)
    name        TEXT    NOT NULL,
    mbid        TEXT,                       -- MusicBrainz id, when found
    same_as     TEXT,                       -- another key with the same MusicBrainz id (one artist, two spellings)
    country     TEXT,
    fetched_at  INTEGER,                    -- last complete lookup
    retry_at    INTEGER,                    -- not before this (after a failure or rate limit)
    failures    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX meta_artists_mbid ON meta_artists (mbid);

CREATE TABLE meta_artist_tags (
    artist_key  TEXT    NOT NULL REFERENCES meta_artists(artist_key) ON DELETE CASCADE,
    tag         TEXT    NOT NULL,           -- normalized ("persian rap")
    kind        TEXT    NOT NULL,           -- genre, scene, mood, era
    source      TEXT    NOT NULL,           -- musicbrainz, lastfm, user
    weight      REAL    NOT NULL,           -- 0..1; a correction: 1 added, 0 removed
    PRIMARY KEY (artist_key, tag, source)
);
CREATE INDEX meta_artist_tags_tag ON meta_artist_tags (tag);

CREATE TABLE meta_similar (
    artist_key    TEXT NOT NULL REFERENCES meta_artists(artist_key) ON DELETE CASCADE,
    similar_key   TEXT NOT NULL,
    similar_name  TEXT NOT NULL,
    match         REAL NOT NULL,            -- 0..1, how similar (Last.fm)
    PRIMARY KEY (artist_key, similar_key)
);

CREATE TABLE meta_tracks (
    track_key     TEXT PRIMARY KEY,         -- source:source_id
    mbid          TEXT,
    release_year  INTEGER,
    album         TEXT,
    fetched_at    INTEGER,
    retry_at      INTEGER,
    failures      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE meta_track_tags (
    track_key  TEXT NOT NULL REFERENCES meta_tracks(track_key) ON DELETE CASCADE,
    tag        TEXT NOT NULL,
    kind       TEXT NOT NULL,
    source     TEXT NOT NULL,
    weight     REAL NOT NULL,
    PRIMARY KEY (track_key, tag, source)
);
