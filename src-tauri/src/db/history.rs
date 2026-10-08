//! Listening history. A play is recorded when it starts and updated when it ends.
//! Deciding whether a play "counts" (and calling tracks::record_play) is Step 11's job.

use super::models::HistoryEntry;
use super::tracks::{map_track, TRACK_COLUMNS, TRACK_FIELDS, TRACK_FROM};
use super::{DbError, Result};
use rusqlite::{params, Connection};

/// Records the start of a play. Returns the history entry id.
pub fn start(conn: &Connection, track_id: i64, started_at: i64) -> Result<i64> {
    conn.execute(
        "INSERT INTO play_history (track_id, started_at) VALUES (?1, ?2)",
        params![track_id, started_at],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Records how a play ended. `completed_at` is None when the track was skipped/abandoned.
pub fn finish(conn: &Connection, id: i64, completed_at: Option<i64>, duration_played_ms: i64) -> Result<()> {
    if duration_played_ms < 0 {
        return Err(DbError::Invalid("duration played is negative"));
    }
    let changed = conn.execute(
        "UPDATE play_history SET completed_at = ?2, duration_played_ms = ?3 WHERE id = ?1",
        params![id, completed_at, duration_played_ms],
    )?;
    if changed == 0 {
        return Err(DbError::NotFound("history entry"));
    }
    Ok(())
}

/// Most recent plays first.
pub fn recent(conn: &Connection, limit: i64) -> Result<Vec<HistoryEntry>> {
    page(conn, None, limit)
}

/// A page of history, newest first: entries that started before `before` (all if None).
/// Pass the last entry's `started_at` to get the next page.
pub fn page(conn: &Connection, before: Option<i64>, limit: i64) -> Result<Vec<HistoryEntry>> {
    let sql = format!(
        "SELECT {TRACK_FIELDS}, h.id, h.started_at, h.completed_at, h.duration_played_ms
         FROM {TRACK_FROM}
         JOIN play_history h ON h.track_id = t.id
         WHERE ?1 IS NULL OR h.started_at < ?1
         ORDER BY h.started_at DESC, h.id DESC
         LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![before, limit], |row| {
        Ok(HistoryEntry {
            track: map_track(row)?,
            id: row.get(TRACK_COLUMNS)?,
            started_at: row.get(TRACK_COLUMNS + 1)?,
            completed_at: row.get(TRACK_COLUMNS + 2)?,
            duration_played_ms: row.get(TRACK_COLUMNS + 3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{test_conn, tracks::sample};

    #[test]
    fn start_finish_and_list_recent() {
        let conn = test_conn();
        let a = sample(&conn, "a", "A");
        let b = sample(&conn, "b", "B");
        let h1 = start(&conn, a.id, 1_000).unwrap();
        let h2 = start(&conn, b.id, 2_000).unwrap();
        finish(&conn, h1, Some(201_000), 200_000).unwrap();
        finish(&conn, h2, None, 5_000).unwrap(); // skipped

        let list = recent(&conn, 10).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].track.title, "B");
        assert_eq!(list[0].completed_at, None);
        assert_eq!(list[1].duration_played_ms, 200_000);
        assert_eq!(recent(&conn, 1).unwrap().len(), 1, "limit respected");
    }

    #[test]
    fn unfinished_play_has_zero_duration() {
        let conn = test_conn();
        let a = sample(&conn, "a", "A");
        start(&conn, a.id, 1).unwrap();
        let entry = &recent(&conn, 1).unwrap()[0];
        assert_eq!((entry.completed_at, entry.duration_played_ms), (None, 0));
    }

    #[test]
    fn pages_continue_where_the_last_one_ended() {
        let conn = test_conn();
        let a = sample(&conn, "a", "A");
        for at in [100, 200, 300, 400, 500] {
            start(&conn, a.id, at).unwrap();
        }
        let first = page(&conn, None, 2).unwrap();
        assert_eq!(first.iter().map(|e| e.started_at).collect::<Vec<_>>(), [500, 400]);
        let second = page(&conn, Some(first.last().unwrap().started_at), 2).unwrap();
        assert_eq!(second.iter().map(|e| e.started_at).collect::<Vec<_>>(), [300, 200]);
        let last = page(&conn, Some(200), 10).unwrap();
        assert_eq!(last.iter().map(|e| e.started_at).collect::<Vec<_>>(), [100]);
    }

    #[test]
    fn invalid_finish_is_rejected() {
        let conn = test_conn();
        assert!(matches!(finish(&conn, 42, None, 0), Err(DbError::NotFound(_))));
        let a = sample(&conn, "a", "A");
        let h = start(&conn, a.id, 1).unwrap();
        assert!(matches!(finish(&conn, h, None, -1), Err(DbError::Invalid(_))));
    }
}
