-- 0010: songs started and abandoned before they counted as a play (a negative signal for
-- recommendations). Plays that failed to load or were interrupted by closing the app aren't skips.
CREATE TABLE skips (
    id           INTEGER PRIMARY KEY,
    track_id     INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    at           INTEGER NOT NULL,
    listened_ms  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX skips_track ON skips (track_id);
