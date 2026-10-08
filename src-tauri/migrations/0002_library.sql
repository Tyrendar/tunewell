-- 0002: the library is the set of tracks with a library_added_at.
-- Tracks also exist for favorites, playlists, history and cache rows, so
-- "remove from library" clears this column instead of deleting the row.

ALTER TABLE tracks ADD COLUMN library_added_at INTEGER;

-- Every track saved before this migration came from playing it: it's in the library.
UPDATE tracks SET library_added_at = created_at;

CREATE INDEX tracks_library_added ON tracks (library_added_at);
CREATE INDEX tracks_play_count    ON tracks (play_count);
