//! Cache index: which tracks have a local audio file, where, and how big.
//! This is only the database side; the CacheManager that owns the files comes in Step 12.

use super::models::CacheEntry;
use super::{DbError, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};

const CACHE_FIELDS: &str = "track_id, file_path, size_bytes, format, created_at, last_accessed_at";

fn map_entry(row: &Row) -> rusqlite::Result<CacheEntry> {
    Ok(CacheEntry {
        track_id: row.get(0)?,
        file_path: row.get(1)?,
        size_bytes: row.get(2)?,
        format: row.get(3)?,
        created_at: row.get(4)?,
        last_accessed_at: row.get(5)?,
    })
}

/// Records (or replaces) the cached file for a track.
pub fn put(conn: &Connection, entry: &CacheEntry) -> Result<()> {
    if entry.size_bytes < 0 {
        return Err(DbError::Invalid("cache size is negative"));
    }
    conn.execute(
        "INSERT INTO cache (track_id, file_path, size_bytes, format, created_at, last_accessed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (track_id) DO UPDATE SET
             file_path = excluded.file_path,
             size_bytes = excluded.size_bytes,
             format = excluded.format,
             created_at = excluded.created_at,
             last_accessed_at = excluded.last_accessed_at",
        params![
            entry.track_id,
            entry.file_path,
            entry.size_bytes,
            entry.format,
            entry.created_at,
            entry.last_accessed_at
        ],
    )?;
    Ok(())
}

pub fn get(conn: &Connection, track_id: i64) -> Result<Option<CacheEntry>> {
    let sql = format!("SELECT {CACHE_FIELDS} FROM cache WHERE track_id = ?1");
    Ok(conn.query_row(&sql, [track_id], map_entry).optional()?)
}

/// Marks a cached file as used now (for least-recently-used cleanup).
pub fn touch(conn: &Connection, track_id: i64, at: i64) -> Result<()> {
    conn.execute("UPDATE cache SET last_accessed_at = ?2 WHERE track_id = ?1", params![track_id, at])?;
    Ok(())
}

/// Removes the index row and returns it, so the caller can delete the file.
pub fn remove(conn: &Connection, track_id: i64) -> Result<Option<CacheEntry>> {
    let sql = format!("DELETE FROM cache WHERE track_id = ?1 RETURNING {CACHE_FIELDS}");
    Ok(conn.query_row(&sql, [track_id], map_entry).optional()?)
}

pub fn total_size(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT COALESCE(SUM(size_bytes), 0) FROM cache", [], |r| r.get(0))?)
}

/// Entries ordered least recently used first: the order cleanup evicts in.
pub fn least_recently_used(conn: &Connection, limit: i64) -> Result<Vec<CacheEntry>> {
    let sql = format!("SELECT {CACHE_FIELDS} FROM cache ORDER BY last_accessed_at, track_id LIMIT ?1");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([limit], map_entry)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{test_conn, tracks::sample};

    fn entry(track_id: i64, path: &str, size: i64, accessed: i64) -> CacheEntry {
        CacheEntry {
            track_id,
            file_path: path.into(),
            size_bytes: size,
            format: Some("opus".into()),
            created_at: 1,
            last_accessed_at: accessed,
        }
    }

    #[test]
    fn put_get_replace_remove() {
        let conn = test_conn();
        let t = sample(&conn, "a", "A");
        put(&conn, &entry(t.id, "a.opus", 100, 1)).unwrap();
        assert_eq!(get(&conn, t.id).unwrap().unwrap().size_bytes, 100);

        put(&conn, &entry(t.id, "a2.opus", 150, 2)).unwrap(); // re-cache replaces, never duplicates
        assert_eq!(get(&conn, t.id).unwrap().unwrap().file_path, "a2.opus");
        assert_eq!(total_size(&conn).unwrap(), 150);

        let removed = remove(&conn, t.id).unwrap().unwrap();
        assert_eq!(removed.file_path, "a2.opus");
        assert_eq!(get(&conn, t.id).unwrap(), None);
        assert_eq!(remove(&conn, t.id).unwrap(), None);
        assert_eq!(total_size(&conn).unwrap(), 0);
    }

    #[test]
    fn two_tracks_cannot_share_a_file() {
        let conn = test_conn();
        let a = sample(&conn, "a", "A");
        let b = sample(&conn, "b", "B");
        put(&conn, &entry(a.id, "same.opus", 1, 1)).unwrap();
        assert!(put(&conn, &entry(b.id, "same.opus", 1, 1)).is_err());
    }

    #[test]
    fn lru_order_follows_touch() {
        let conn = test_conn();
        let ids: Vec<i64> = ["a", "b", "c"].iter().map(|s| sample(&conn, s, s).id).collect();
        for (i, id) in ids.iter().enumerate() {
            put(&conn, &entry(*id, &format!("{i}.opus"), 10, i as i64)).unwrap();
        }
        touch(&conn, ids[0], 100).unwrap(); // "a" becomes the most recent
        let order: Vec<i64> = least_recently_used(&conn, 10).unwrap().into_iter().map(|e| e.track_id).collect();
        assert_eq!(order, [ids[1], ids[2], ids[0]]);
        assert_eq!(total_size(&conn).unwrap(), 30);
    }
}
