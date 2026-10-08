-- 0006: app state saved between runs (e.g. the queue and playback position), as JSON.
-- Unlike settings, this is written often and never edited by the user.
CREATE TABLE app_state (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);
