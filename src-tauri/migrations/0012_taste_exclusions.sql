-- 0012: songs and playlists left out of the taste profile. Their listening doesn't shape
-- recommendations, and nothing like them is recommended.
ALTER TABLE playlists ADD COLUMN taste_excluded INTEGER NOT NULL DEFAULT 0;

CREATE TABLE taste_excluded_tracks (
    track_id     INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    excluded_at  INTEGER NOT NULL
);
