-- 0001: initial schema.
-- Conventions:
--   * timestamps are INTEGER unix epoch milliseconds (UTC)
--   * durations are INTEGER milliseconds
--   * "source" identifies a music provider ('youtube', later others);
--     nothing else in the schema is provider-specific.

CREATE TABLE artists (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    name_key    TEXT    NOT NULL UNIQUE,      -- normalized name, for de-duplication
    created_at  INTEGER NOT NULL
);

CREATE TABLE albums (
    id          INTEGER PRIMARY KEY,
    title       TEXT    NOT NULL,
    title_key   TEXT    NOT NULL,             -- normalized title
    artist_id   INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    artwork_url TEXT,
    created_at  INTEGER NOT NULL
);
-- One album per (artist, title); COALESCE so albums without an artist also de-duplicate
-- (plain UNIQUE treats NULLs as distinct).
CREATE UNIQUE INDEX albums_artist_title ON albums (COALESCE(artist_id, 0), title_key);

CREATE TABLE tracks (
    id              INTEGER PRIMARY KEY,
    source          TEXT    NOT NULL,
    source_id       TEXT    NOT NULL,
    title           TEXT    NOT NULL,
    artist_id       INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    album_id        INTEGER REFERENCES albums(id)  ON DELETE SET NULL,
    duration_ms     INTEGER,                  -- NULL when the source doesn't know
    artwork_url     TEXT,
    source_url      TEXT,
    created_at      INTEGER NOT NULL,
    last_played_at  INTEGER,
    play_count      INTEGER NOT NULL DEFAULT 0,
    UNIQUE (source, source_id)
);
CREATE INDEX tracks_artist      ON tracks (artist_id);
CREATE INDEX tracks_album       ON tracks (album_id);
CREATE INDEX tracks_last_played ON tracks (last_played_at);

CREATE TABLE playlists (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- Own id per entry so the same track can appear twice in a playlist.
-- position is kept contiguous (0..n-1) by the repository.
CREATE TABLE playlist_tracks (
    id           INTEGER PRIMARY KEY,
    playlist_id  INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id     INTEGER NOT NULL REFERENCES tracks(id)    ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    added_at     INTEGER NOT NULL
);
CREATE INDEX playlist_tracks_order ON playlist_tracks (playlist_id, position);
CREATE INDEX playlist_tracks_track ON playlist_tracks (track_id);

CREATE TABLE favorites (
    track_id    INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL
);

CREATE TABLE play_history (
    id                  INTEGER PRIMARY KEY,
    track_id            INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    started_at          INTEGER NOT NULL,
    completed_at        INTEGER,              -- NULL while playing or if abandoned
    duration_played_ms  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX play_history_started ON play_history (started_at);
CREATE INDEX play_history_track   ON play_history (track_id);

-- One cached audio file per track (prevents duplicate cache files by construction).
CREATE TABLE cache (
    track_id          INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    file_path         TEXT    NOT NULL UNIQUE,
    size_bytes        INTEGER NOT NULL,
    format            TEXT,                   -- e.g. 'opus', 'm4a'
    created_at        INTEGER NOT NULL,
    last_accessed_at  INTEGER NOT NULL        -- drives least-recently-used cleanup
);
CREATE INDEX cache_lru ON cache (last_accessed_at);

-- Keep playlist positions contiguous on every delete, including cascades from
-- deleting a track or playlist (which bypass the repository code).
CREATE TRIGGER playlist_tracks_close_gap AFTER DELETE ON playlist_tracks
BEGIN
    UPDATE playlist_tracks
       SET position = position - 1
     WHERE playlist_id = OLD.playlist_id AND position > OLD.position;
END;
