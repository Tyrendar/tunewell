//! Local SQLite storage: connection setup, migrations, and repositories.
//!
//! Repository functions take `&Connection` so they are easy to test against an
//! in-memory database. The running app holds a single connection in [`Db`]
//! (one user, one process: a connection pool would add nothing).

pub mod app_state;
pub mod cache;
pub mod favorites;
pub mod history;
pub mod meta;
mod migrations;
pub mod models;
pub mod playlists;
pub mod tracks;

#[cfg(test)]
mod perf;

use rusqlite::Connection;
use std::fmt;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// App-wide database handle, stored in Tauri's managed state.
pub struct Db(pub Mutex<Connection>);

#[derive(Debug)]
pub enum DbError {
    Sqlite(rusqlite::Error),
    /// The database was written by a newer version of the app; refuse rather than corrupt it.
    SchemaTooNew { found: i64, supported: i64 },
    NotFound(&'static str),
    Invalid(&'static str),
    /// A problem with a readable explanation for the user (e.g. "Can't write to that folder").
    Message(String),
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DbError::Sqlite(e) => write!(f, "database error: {e}"),
            DbError::SchemaTooNew { found, supported } => write!(
                f,
                "database schema version {found} is newer than this app supports ({supported}); update the app"
            ),
            DbError::NotFound(what) => write!(f, "{what} not found"),
            DbError::Invalid(why) => write!(f, "invalid input: {why}"),
            DbError::Message(text) => write!(f, "{text}"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        DbError::Sqlite(e)
    }
}

pub type Result<T> = std::result::Result<T, DbError>;

/// Opens (creating if needed) the database file, configures it, and applies pending migrations.
pub fn open(path: &Path) -> Result<Connection> {
    let mut conn = Connection::open(path)?;
    // WAL: readers don't block the writer and writes survive crashes well.
    conn.pragma_update_and_check(None, "journal_mode", "WAL", |r| r.get::<_, String>(0))?;
    conn.pragma_update(None, "synchronous", "NORMAL")?; // durable enough with WAL, much faster
    configure_common(&conn)?;
    migrations::run(&mut conn)?;
    Ok(conn)
}

fn configure_common(conn: &Connection) -> Result<()> {
    // SQLite leaves foreign keys OFF by default, per connection.
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(Duration::from_secs(5))?;
    Ok(())
}

/// Runs `work` atomically: all of its changes are kept, or none are.
///
/// Uses a SAVEPOINT rather than BEGIN, so atomic operations can call each
/// other (SQLite can't nest transactions, but savepoints nest). Savepoints with
/// the same name stack: RELEASE / ROLLBACK TO address the innermost one.
pub(crate) fn atomic<T>(conn: &Connection, work: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    conn.execute_batch("SAVEPOINT atomic")?;
    match work(conn) {
        Ok(value) => {
            conn.execute_batch("RELEASE atomic")?;
            Ok(value)
        }
        Err(e) => {
            // Undo this level's changes, then drop the savepoint; the original error wins.
            let _ = conn.execute_batch("ROLLBACK TO atomic; RELEASE atomic");
            Err(e)
        }
    }
}

/// Current time as unix epoch milliseconds, the timestamp format used throughout the schema.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Normalization used for de-duplicating artist/album names:
/// trimmed, inner whitespace collapsed, lowercased.
pub(crate) fn normalize_key(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Fresh, fully migrated in-memory database for tests.
#[cfg(test)]
pub(crate) fn test_conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_common(&conn).unwrap();
    migrations::run(&mut conn).unwrap();
    conn
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("tunewell-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("test.db")
    }

    #[test]
    fn file_database_is_configured_and_persists_across_reopen() {
        let path = temp_db_path("reopen");
        {
            let conn = open(&path).unwrap();
            let mode: String = conn.pragma_query_value(None, "journal_mode", |r| r.get(0)).unwrap();
            assert_eq!(mode, "wal");
            let fk: i64 = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0)).unwrap();
            assert_eq!(fk, 1);
            conn.execute("INSERT INTO playlists (name, created_at, updated_at) VALUES ('Kept', 1, 1)", [])
                .unwrap();
        }
        // Reopening runs migrations again: must be a no-op that keeps data.
        let conn = open(&path).unwrap();
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, migrations::latest_version());
        let name: String = conn.query_row("SELECT name FROM playlists", [], |r| r.get(0)).unwrap();
        assert_eq!(name, "Kept");
    }

    #[test]
    fn refuses_database_from_newer_app_version() {
        let path = temp_db_path("newer");
        {
            let conn = open(&path).unwrap();
            conn.pragma_update(None, "user_version", 999).unwrap();
        }
        match open(&path) {
            Err(DbError::SchemaTooNew { found: 999, .. }) => {}
            other => panic!("expected SchemaTooNew, got {other:?}"),
        }
    }

    #[test]
    fn atomic_rolls_back_on_error_and_nests() {
        let conn = test_conn();
        let insert = |c: &Connection, name: &str| -> Result<()> {
            c.execute("INSERT INTO playlists (name, created_at, updated_at) VALUES (?1, 1, 1)", [name])?;
            Ok(())
        };
        let count = || -> i64 { conn.query_row("SELECT COUNT(*) FROM playlists", [], |r| r.get(0)).unwrap() };

        // Inner failure inside an outer success: only the inner work is undone.
        atomic(&conn, |c| {
            insert(c, "outer")?;
            let inner: Result<()> = atomic(c, |c| {
                insert(c, "inner")?;
                Err(DbError::Invalid("boom"))
            });
            assert!(inner.is_err());
            Ok(())
        })
        .unwrap();
        assert_eq!(count(), 1);

        // Outer failure undoes everything, including a successful inner part.
        let result: Result<()> = atomic(&conn, |c| {
            atomic(c, |c| insert(c, "a"))?;
            insert(c, "b")?;
            Err(DbError::Invalid("boom"))
        });
        assert!(result.is_err());
        assert_eq!(count(), 1);

        // And the connection is still usable afterwards.
        atomic(&conn, |c| insert(c, "after")).unwrap();
        assert_eq!(count(), 2);
    }

    #[test]
    fn normalize_key_collapses_case_and_whitespace() {
        assert_eq!(normalize_key("  The   National "), "the national");
    }
}
