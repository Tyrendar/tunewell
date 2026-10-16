//! Favorite tracks. Adding is idempotent.

use super::models::FavoriteTrack;
use super::tracks::{map_track, TRACK_COLUMNS, TRACK_FIELDS, TRACK_FROM};
use super::{now_ms, Result};
use rusqlite::{params, Connection, OptionalExtension};

pub fn add(conn: &Connection, track_id: i64) -> Result<()> {
    add_at(conn, track_id, now_ms())
}

/// Adds with an explicit timestamp. Already a favorite: keeps the original date.
pub fn add_at(conn: &Connection, track_id: i64, at: i64) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO favorites (track_id, created_at) VALUES (?1, ?2)",
        params![track_id, at],
    )?;
    Ok(())
}

/// Returns true if the track was a favorite.
pub fn remove(conn: &Connection, track_id: i64) -> Result<bool> {
    Ok(conn.execute("DELETE FROM favorites WHERE track_id = ?1", [track_id])? > 0)
}

/// Every favorite song's id (the cache keeps them like songs of a playlist in use).
pub fn track_ids(conn: &Connection) -> Result<std::collections::HashSet<i64>> {
    let mut stmt = conn.prepare("SELECT track_id FROM favorites")?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn is_favorite(conn: &Connection, track_id: i64) -> Result<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM favorites WHERE track_id = ?1)", [track_id], |r| r.get(0))?)
}

fn favorite_select(filter: &str) -> String {
    format!("SELECT {TRACK_FIELDS}, f.created_at FROM {TRACK_FROM} JOIN favorites f ON f.track_id = t.id {filter}")
}

fn map_favorite(row: &rusqlite::Row) -> rusqlite::Result<FavoriteTrack> {
    Ok(FavoriteTrack { track: map_track(row)?, favorited_at: row.get(TRACK_COLUMNS)? })
}

/// Favorites, most recently favorited first.
pub fn list(conn: &Connection) -> Result<Vec<FavoriteTrack>> {
    let mut stmt = conn.prepare(&favorite_select("ORDER BY f.created_at DESC, f.rowid DESC"))?;
    let rows = stmt.query_map([], map_favorite)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get(conn: &Connection, track_id: i64) -> Result<Option<FavoriteTrack>> {
    Ok(conn.query_row(&favorite_select("WHERE f.track_id = ?1"), [track_id], map_favorite).optional()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{test_conn, tracks::sample};

    #[test]
    fn add_list_check_remove() {
        let conn = test_conn();
        let a = sample(&conn, "a", "A");
        let b = sample(&conn, "b", "B");
        add(&conn, a.id).unwrap();
        add(&conn, b.id).unwrap();
        add(&conn, a.id).unwrap(); // idempotent

        let titles: Vec<_> = list(&conn).unwrap().into_iter().map(|f| f.track.title).collect();
        assert_eq!(titles, ["B", "A"], "newest first, no duplicates");
        assert!(is_favorite(&conn, a.id).unwrap());

        assert!(remove(&conn, a.id).unwrap());
        assert!(!remove(&conn, a.id).unwrap());
        assert!(!is_favorite(&conn, a.id).unwrap());
    }

    #[test]
    fn favoriting_a_missing_track_fails() {
        let conn = test_conn();
        assert!(add(&conn, 999).is_err(), "foreign key must reject unknown tracks");
    }
}
