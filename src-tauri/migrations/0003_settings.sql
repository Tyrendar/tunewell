-- 0003: app settings as simple key/value pairs (values are JSON-free strings).
CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);
