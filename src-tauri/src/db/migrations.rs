//! Schema migrations, tracked with SQLite's built-in `PRAGMA user_version`.
//!
//! Each entry is applied once, in order, inside its own transaction. To change
//! the schema, append a new file; never edit a migration that has shipped.

use super::{DbError, Result};
use rusqlite::Connection;

const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_initial.sql"),
    include_str!("../../migrations/0002_library.sql"),
    include_str!("../../migrations/0003_settings.sql"),
    include_str!("../../migrations/0004_playlist_played.sql"),
    include_str!("../../migrations/0005_thumbnails.sql"),
    include_str!("../../migrations/0006_app_state.sql"),
    include_str!("../../migrations/0007_history_index.sql"),
    include_str!("../../migrations/0008_playlist_origin.sql"),
    include_str!("../../migrations/0009_playlist_cover.sql"),
    include_str!("../../migrations/0010_skips.sql"),
    include_str!("../../migrations/0011_keep_offline.sql"),
    include_str!("../../migrations/0012_taste_exclusions.sql"),
    include_str!("../../migrations/0013_music_metadata.sql"),
    include_str!("../../migrations/0014_taste_intents.sql"),
];

pub fn latest_version() -> i64 {
    MIGRATIONS.len() as i64
}

pub fn run(conn: &mut Connection) -> Result<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if current > latest_version() {
        return Err(DbError::SchemaTooNew { found: current, supported: latest_version() });
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (index + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_all_tables_and_sets_version() {
        let conn = crate::db::test_conn();
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, latest_version());

        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap();
        let tables: Vec<String> = stmt.query_map([], |r| r.get(0)).unwrap().map(|t| t.unwrap()).collect();
        for expected in [
            "albums", "app_state", "artists", "cache", "favorites", "play_history", "playlist_tracks", "playlists", "settings", "skips", "tracks",
        ] {
            assert!(tables.contains(&expected.to_string()), "missing table {expected}");
        }
    }

    #[test]
    fn upgrades_a_version_1_database_keeping_its_data() {
        // A database as the Step 2 app left it: only migration 1, with a track in it.
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute(
            "INSERT INTO tracks (source, source_id, title, created_at, play_count) VALUES ('youtube', 'abc', 'Old', 1234, 7)",
            [],
        )
        .unwrap();

        run(&mut conn).unwrap();

        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, latest_version());
        let (title, plays, added): (String, i64, Option<i64>) = conn
            .query_row("SELECT title, play_count, library_added_at FROM tracks", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!((title.as_str(), plays, added), ("Old", 7, Some(1234)), "existing tracks join the library");
    }

    #[test]
    fn running_twice_is_a_no_op() {
        let mut conn = crate::db::test_conn();
        run(&mut conn).unwrap();
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, latest_version());
    }
}
