-- 0007: listens by (time, song) so "most played in the last 4 weeks" is counted from the
-- index alone. It also serves everything the time-only index did, which it replaces.
CREATE INDEX play_history_started_track ON play_history (started_at, track_id);
DROP INDEX play_history_started;
