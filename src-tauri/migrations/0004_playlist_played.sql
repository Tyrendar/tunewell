-- 0004: when each playlist was last played from its page. A playlist played or
-- edited recently counts as "in use", which protects its songs in the cache.
ALTER TABLE playlists ADD COLUMN last_played_at INTEGER;
