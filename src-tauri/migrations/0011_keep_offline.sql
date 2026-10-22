-- 0011: playlists kept for offline listening (Android's Download). Their songs are
-- downloaded, including ones added later, and the cache never removes them.
-- (Favorites' flag is the setting offline.favorites.)
ALTER TABLE playlists ADD COLUMN keep_offline INTEGER NOT NULL DEFAULT 0;
