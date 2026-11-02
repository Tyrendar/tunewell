-- 0014: strong signs of liking a song that aren't plays: you searched for it and played it, or
-- put it next or in the queue yourself. Recorded on Android, for the taste profile.
CREATE TABLE taste_intents (
    id        INTEGER PRIMARY KEY,
    track_id  INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    kind      TEXT    NOT NULL,             -- search_play, play_next, queue_add
    at        INTEGER NOT NULL
);
CREATE INDEX taste_intents_track ON taste_intents (track_id);
