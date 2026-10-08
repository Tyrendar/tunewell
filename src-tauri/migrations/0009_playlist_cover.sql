-- 0009: an imported playlist's own cover image and description (e.g. from YouTube).
-- Playlists made here keep using a mosaic of their songs' artwork.
ALTER TABLE playlists ADD COLUMN cover_url TEXT;
ALTER TABLE playlists ADD COLUMN description TEXT;
