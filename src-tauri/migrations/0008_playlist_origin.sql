-- 0008: where an imported playlist came from, so importing it again can update it.
-- Generic (not Spotify-specific): origin_source is e.g. 'spotify' or 'youtube'.
ALTER TABLE playlists ADD COLUMN origin_source TEXT;
-- The source's id for the playlist (for a file export: the playlist's name).
ALTER TABLE playlists ADD COLUMN origin_id TEXT;
ALTER TABLE playlists ADD COLUMN imported_at INTEGER;
CREATE INDEX playlists_origin ON playlists (origin_source, origin_id);

-- The source's id for the song an entry was imported from (e.g. a Spotify track id), so a
-- re-import reuses earlier matches, including ones picked by hand.
ALTER TABLE playlist_tracks ADD COLUMN origin_id TEXT;
