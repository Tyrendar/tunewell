//! App state kept between runs, as JSON values by key.

use super::{now_ms, Result};
use rusqlite::{params, Connection, OptionalExtension};

/// Largest value accepted (a queue of a few thousand songs fits easily).
pub const MAX_VALUE_BYTES: usize = 4 * 1024 * 1024;

pub fn get(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn.query_row("SELECT value FROM app_state WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

pub fn set(conn: &Connection, key: &str, value: &str) -> Result<()> {
    if value.len() > MAX_VALUE_BYTES {
        return Err(super::DbError::Invalid("saved state too large"));
    }
    conn.execute(
        "INSERT INTO app_state (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_ms()],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_conn;

    #[test]
    fn set_get_overwrite_and_size_limit() {
        let conn = test_conn();
        assert_eq!(get(&conn, "playback").unwrap(), None);
        set(&conn, "playback", r#"{"a":1}"#).unwrap();
        set(&conn, "playback", r#"{"a":2}"#).unwrap();
        assert_eq!(get(&conn, "playback").unwrap().as_deref(), Some(r#"{"a":2}"#));
        assert!(set(&conn, "playback", &"x".repeat(MAX_VALUE_BYTES + 1)).is_err());
    }
}
