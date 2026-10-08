-- 0005: two artwork sizes per track. artwork_url is the large image (covers, tiles);
-- thumbnail_url the small one (list rows). Existing rows are filled in at startup by the
-- track's music source (it knows how its image URLs work).
ALTER TABLE tracks ADD COLUMN thumbnail_url TEXT;
