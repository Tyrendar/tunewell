//! Playlists and their ordered entries. Entry positions are kept contiguous
//! (0..n-1): moves are handled here; gaps from deletes are closed by the
//! `playlist_tracks_close_gap` trigger, so cascades stay correct too.

use super::models::{Playlist, PlaylistEntry};
use super::tracks::{map_track, TRACK_COLUMNS, TRACK_FIELDS, TRACK_FROM};
use super::{atomic, now_ms, DbError, Result};
use rusqlite::{params, Connection, OptionalExtension};

const PLAYLIST_SELECT: &str = "
    SELECT p.id, p.name, p.created_at, p.updated_at, p.last_played_at,
           p.origin_source, p.origin_id, p.imported_at, p.cover_url, p.description,
           (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id),
           (SELECT COUNT(*) - COUNT(DISTINCT pt.track_id) FROM playlist_tracks pt WHERE pt.playlist_id = p.id)
    FROM playlists p";

fn map_playlist(row: &rusqlite::Row) -> rusqlite::Result<Playlist> {
    Ok(Playlist {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
        last_played_at: row.get(4)?,
        origin_source: row.get(5)?,
        origin_id: row.get(6)?,
        imported_at: row.get(7)?,
        cover_url: row.get(8)?,
        description: row.get(9)?,
        track_count: row.get(10)?,
        duplicates: row.get(11)?,
    })
}

fn clean_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() {
        Err(DbError::Invalid("playlist name is empty"))
    } else {
        Ok(name)
    }
}

pub fn create(conn: &Connection, name: &str) -> Result<Playlist> {
    let name = clean_name(name)?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO playlists (name, created_at, updated_at) VALUES (?1, ?2, ?2)",
        params![name, now],
    )?;
    get(conn, conn.last_insert_rowid())?.ok_or(DbError::NotFound("playlist"))
}

pub fn get(conn: &Connection, id: i64) -> Result<Option<Playlist>> {
    let sql = format!("{PLAYLIST_SELECT} WHERE p.id = ?1");
    Ok(conn.query_row(&sql, [id], map_playlist).optional()?)
}

/// All playlists, oldest first (the order they were created in).
pub fn list(conn: &Connection) -> Result<Vec<Playlist>> {
    let sql = format!("{PLAYLIST_SELECT} ORDER BY p.created_at, p.id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], map_playlist)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn rename(conn: &Connection, id: i64, name: &str) -> Result<()> {
    let name = clean_name(name)?;
    let changed = conn.execute(
        "UPDATE playlists SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_ms()],
    )?;
    if changed == 0 {
        return Err(DbError::NotFound("playlist"));
    }
    Ok(())
}

/// Records that the playlist was played from its page.
pub fn mark_played(conn: &Connection, id: i64, at: i64) -> Result<()> {
    if conn.execute("UPDATE playlists SET last_played_at = ?2 WHERE id = ?1", params![id, at])? == 0 {
        return Err(DbError::NotFound("playlist"));
    }
    Ok(())
}

/// Songs in playlists played or edited since `since`: the cache keeps these.
pub fn tracks_in_playlists_used_since(conn: &Connection, since: i64) -> Result<std::collections::HashSet<i64>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT pt.track_id FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
         WHERE max(COALESCE(p.last_played_at, 0), p.updated_at) >= ?1",
    )?;
    let rows = stmt.query_map([since], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The most recent playlist imported from this origin (e.g. a Spotify playlist imported before).
pub fn find_by_origin(conn: &Connection, source: &str, origin_id: &str) -> Result<Option<Playlist>> {
    let sql = format!("{PLAYLIST_SELECT} WHERE p.origin_source = ?1 AND p.origin_id = ?2 ORDER BY p.imported_at DESC LIMIT 1");
    Ok(conn.query_row(&sql, params![source, origin_id], map_playlist).optional()?)
}

/// Replaces a playlist's entries with `entries` (in order) and records where it was imported from.
/// Each entry is a saved track plus the source's id for the song it was matched from.
pub fn replace_with_import(
    conn: &Connection,
    playlist_id: i64,
    origin: (&str, &str),
    entries: &[(i64, Option<&str>)],
    at: i64,
) -> Result<()> {
    atomic(conn, |tx| {
        let changed = tx.execute(
            "UPDATE playlists SET origin_source = ?2, origin_id = ?3, imported_at = ?4, updated_at = ?4 WHERE id = ?1",
            params![playlist_id, origin.0, origin.1, at],
        )?;
        if changed == 0 {
            return Err(DbError::NotFound("playlist"));
        }
        tx.execute("DELETE FROM playlist_tracks WHERE playlist_id = ?1", [playlist_id])?;
        let mut insert = tx.prepare(
            "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at, origin_id) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for (position, (track_id, origin_id)) in entries.iter().enumerate() {
            insert.execute(params![playlist_id, track_id, position as i64, at, origin_id])?;
        }
        Ok(())
    })
}

/// Sets an imported playlist's own cover and description (None clears them).
pub fn set_cover_and_description(conn: &Connection, id: i64, cover_url: Option<&str>, description: Option<&str>) -> Result<()> {
    if conn.execute(
        "UPDATE playlists SET cover_url = ?2, description = ?3 WHERE id = ?1",
        params![id, cover_url, description],
    )? == 0
    {
        return Err(DbError::NotFound("playlist"));
    }
    Ok(())
}

/// Deletes a playlist and its entries (not the tracks themselves).
pub fn delete(conn: &Connection, id: i64) -> Result<()> {
    if conn.execute("DELETE FROM playlists WHERE id = ?1", [id])? == 0 {
        return Err(DbError::NotFound("playlist"));
    }
    Ok(())
}

/// Appends a track to the end of a playlist. Returns the new entry id.
pub fn add_track(conn: &Connection, playlist_id: i64, track_id: i64) -> Result<i64> {
    atomic(conn, |tx| {
        if !touch(&tx, playlist_id)? {
            return Err(DbError::NotFound("playlist"));
        }
        tx.execute(
            "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
             VALUES (?1, ?2,
                     (SELECT COALESCE(MAX(position) + 1, 0) FROM playlist_tracks WHERE playlist_id = ?1),
                     ?3)",
            params![playlist_id, track_id, now_ms()],
        )?;
        let entry_id = tx.last_insert_rowid();
        Ok(entry_id)
    })
}

/// Removes the entries that repeat a song already earlier in the playlist (the first stays
/// where it is). Returns how many were removed.
pub fn remove_duplicates(conn: &Connection, playlist_id: i64) -> Result<usize> {
    atomic(conn, |tx| {
        if !touch(&tx, playlist_id)? {
            return Err(DbError::NotFound("playlist"));
        }
        let repeats: Vec<i64> = {
            let mut stmt = tx.prepare(
                "SELECT pt.id FROM playlist_tracks pt
                 WHERE pt.playlist_id = ?1 AND EXISTS (
                     SELECT 1 FROM playlist_tracks first
                     WHERE first.playlist_id = ?1 AND first.track_id = pt.track_id AND first.position < pt.position)",
            )?;
            let ids = stmt.query_map([playlist_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            ids
        };
        // One at a time: the trigger closes each gap.
        for id in &repeats {
            tx.execute("DELETE FROM playlist_tracks WHERE id = ?1", [id])?;
        }
        Ok(repeats.len())
    })
}

/// A playlist holding a song: which, and how many times.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Holding {
    pub playlist_id: i64,
    pub name: String,
    pub times: i64,
}

/// The playlists that already have this song (by the source's id for it), in list order.
pub fn containing(conn: &Connection, source: &str, source_id: &str) -> Result<Vec<Holding>> {
    let mut stmt = conn.prepare(
        "SELECT p.id, p.name, COUNT(*) FROM playlists p
         JOIN playlist_tracks pt ON pt.playlist_id = p.id
         JOIN tracks t ON t.id = pt.track_id
         WHERE t.source = ?1 AND t.source_id = ?2
         GROUP BY p.id ORDER BY p.created_at, p.id",
    )?;
    let rows = stmt.query_map(params![source, source_id], |r| Ok(Holding { playlist_id: r.get(0)?, name: r.get(1)?, times: r.get(2)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Removes one entry; the trigger closes the gap it leaves.
pub fn remove_entry(conn: &Connection, entry_id: i64) -> Result<()> {
    atomic(conn, |tx| {
        let (playlist_id, _) = entry_location(&tx, entry_id)?;
        tx.execute("DELETE FROM playlist_tracks WHERE id = ?1", [entry_id])?;
        touch(&tx, playlist_id)?;
        Ok(())
    })
}

/// Moves an entry to `new_position` (clamped to the playlist bounds), shifting the entries in between.
pub fn move_entry(conn: &Connection, entry_id: i64, new_position: i64) -> Result<()> {
    atomic(conn, |tx| {
        let (playlist_id, old) = entry_location(&tx, entry_id)?;
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id = ?1",
            [playlist_id],
            |r| r.get(0),
        )?;
        let new = new_position.clamp(0, count - 1);
        if new > old {
            tx.execute(
                "UPDATE playlist_tracks SET position = position - 1
                 WHERE playlist_id = ?1 AND position > ?2 AND position <= ?3",
                params![playlist_id, old, new],
            )?;
        } else if new < old {
            tx.execute(
                "UPDATE playlist_tracks SET position = position + 1
                 WHERE playlist_id = ?1 AND position >= ?3 AND position < ?2",
                params![playlist_id, old, new],
            )?;
        }
        if new != old {
            tx.execute("UPDATE playlist_tracks SET position = ?2 WHERE id = ?1", params![entry_id, new])?;
            touch(&tx, playlist_id)?;
        }
        Ok(())
    })
}

/// A playlist's entries in order, with full track data.
pub fn entries(conn: &Connection, playlist_id: i64) -> Result<Vec<PlaylistEntry>> {
    let sql = format!(
        "SELECT {TRACK_FIELDS}, pt.id, pt.position, pt.added_at, pt.origin_id
         FROM {TRACK_FROM}
         JOIN playlist_tracks pt ON pt.track_id = t.id
         WHERE pt.playlist_id = ?1
         ORDER BY pt.position"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([playlist_id], |row| {
        Ok(PlaylistEntry {
            track: map_track(row)?,
            entry_id: row.get(TRACK_COLUMNS)?,
            position: row.get(TRACK_COLUMNS + 1)?,
            added_at: row.get(TRACK_COLUMNS + 2)?,
            origin_id: row.get(TRACK_COLUMNS + 3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Artwork of the first few songs (in playlist order, one per distinct image), for a cover mosaic.
pub fn cover_artwork(conn: &Connection, playlist_id: i64, limit: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT t.artwork_url FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
         WHERE pt.playlist_id = ?1 AND t.artwork_url IS NOT NULL
         GROUP BY t.artwork_url ORDER BY MIN(pt.position) LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![playlist_id, limit], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn entry_location(conn: &Connection, entry_id: i64) -> Result<(i64, i64)> {
    conn.query_row(
        "SELECT playlist_id, position FROM playlist_tracks WHERE id = ?1",
        [entry_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .ok_or(DbError::NotFound("playlist entry"))
}

/// Bumps updated_at; returns false if the playlist doesn't exist.
fn touch(conn: &Connection, playlist_id: i64) -> Result<bool> {
    Ok(conn.execute("UPDATE playlists SET updated_at = ?2 WHERE id = ?1", params![playlist_id, now_ms()])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{test_conn, tracks::sample};

    /// Titles in playlist order, plus a check that positions are exactly 0..n-1.
    fn order(conn: &Connection, playlist_id: i64) -> Vec<String> {
        let list = entries(conn, playlist_id).unwrap();
        for (i, e) in list.iter().enumerate() {
            assert_eq!(e.position, i as i64, "positions must stay contiguous");
        }
        list.into_iter().map(|e| e.track.title).collect()
    }

    fn playlist_abcd(conn: &Connection) -> (i64, Vec<i64>) {
        let p = create(conn, "Test").unwrap();
        let entries = ["A", "B", "C", "D"]
            .iter()
            .map(|t| add_track(conn, p.id, sample(conn, t, t).id).unwrap())
            .collect();
        (p.id, entries)
    }

    #[test]
    fn create_get_list_rename_delete() {
        let conn = test_conn();
        let p = create(&conn, "  Workout ").unwrap();
        assert_eq!(p.name, "Workout");
        assert_eq!(p.track_count, 0);
        create(&conn, "Chill").unwrap();
        let names: Vec<_> = list(&conn).unwrap().into_iter().map(|p| p.name).collect();
        assert_eq!(names, ["Workout", "Chill"]);

        rename(&conn, p.id, "Running").unwrap();
        assert_eq!(get(&conn, p.id).unwrap().unwrap().name, "Running");

        delete(&conn, p.id).unwrap();
        assert_eq!(get(&conn, p.id).unwrap(), None);
        assert!(matches!(delete(&conn, p.id), Err(DbError::NotFound(_))));
        assert!(matches!(rename(&conn, p.id, "x"), Err(DbError::NotFound(_))));
    }

    #[test]
    fn duplicates_are_counted_found_and_removed_keeping_the_first() {
        let conn = test_conn();
        let (p, _) = playlist_abcd(&conn);
        let a = sample(&conn, "A", "A").id;
        let c = sample(&conn, "C", "C").id;
        add_track(&conn, p, a).unwrap();
        add_track(&conn, p, c).unwrap();
        add_track(&conn, p, a).unwrap();
        assert_eq!(order(&conn, p), ["A", "B", "C", "D", "A", "C", "A"]);
        assert_eq!(get(&conn, p).unwrap().unwrap().duplicates, 3);

        let other = create(&conn, "Other").unwrap();
        add_track(&conn, other.id, a).unwrap();
        let track = super::super::tracks::get_track(&conn, a).unwrap().unwrap();
        let held = containing(&conn, &track.source, &track.source_id).unwrap();
        assert_eq!(
            held.iter().map(|h| (h.name.as_str(), h.times)).collect::<Vec<_>>(),
            [("Test", 3), ("Other", 1)]
        );
        assert_eq!(containing(&conn, "youtube", "nothere").unwrap(), []);

        assert_eq!(remove_duplicates(&conn, p).unwrap(), 3);
        assert_eq!(order(&conn, p), ["A", "B", "C", "D"]);
        assert_eq!(get(&conn, p).unwrap().unwrap().duplicates, 0);
        assert_eq!(remove_duplicates(&conn, p).unwrap(), 0);
        assert!(matches!(remove_duplicates(&conn, 999), Err(DbError::NotFound(_))));
    }

    #[test]
    fn cover_artwork_is_distinct_and_in_order() {
        let conn = test_conn();
        let p = create(&conn, "Mix").unwrap();
        let art = |id: &str, url: Option<&str>| {
            crate::db::tracks::upsert_track(
                &conn,
                &crate::db::models::NewTrack {
                    source: "test".into(),
                    source_id: id.into(),
                    title: id.into(),
                    artwork_url: url.map(String::from),
                    ..Default::default()
                },
            )
            .unwrap()
            .id
        };
        for (id, url) in [("a", Some("u1")), ("b", None), ("c", Some("u2")), ("d", Some("u1")), ("e", Some("u3"))] {
            add_track(&conn, p.id, art(id, url)).unwrap();
        }
        assert_eq!(cover_artwork(&conn, p.id, 4).unwrap(), ["u1", "u2", "u3"]);
        assert_eq!(cover_artwork(&conn, p.id, 2).unwrap(), ["u1", "u2"]);
    }

    #[test]
    fn songs_in_recently_played_or_edited_playlists_are_in_use() {
        let conn = test_conn();
        let (a, b, c) = (sample(&conn, "a", "A").id, sample(&conn, "b", "B").id, sample(&conn, "c", "C").id);
        let mk = |name: &str, tracks: &[i64], updated: i64, played: Option<i64>| {
            let p = create(&conn, name).unwrap().id;
            for t in tracks {
                add_track(&conn, p, *t).unwrap();
            }
            conn.execute("UPDATE playlists SET updated_at = ?2, last_played_at = ?3 WHERE id = ?1", params![p, updated, played])
                .unwrap();
            p
        };
        mk("played recently", &[a], 100, Some(5_000));
        mk("edited recently", &[b], 6_000, None);
        mk("old", &[c], 100, Some(200));
        let used = tracks_in_playlists_used_since(&conn, 1_000).unwrap();
        assert_eq!(used, [a, b].into_iter().collect());
    }

    #[test]
    fn mark_played_sets_the_date() {
        let conn = test_conn();
        let p = create(&conn, "P").unwrap();
        assert_eq!(p.last_played_at, None);
        mark_played(&conn, p.id, 42).unwrap();
        assert_eq!(get(&conn, p.id).unwrap().unwrap().last_played_at, Some(42));
        assert!(matches!(mark_played(&conn, 999, 1), Err(DbError::NotFound(_))));
    }

    #[test]
    fn rejects_blank_names() {
        let conn = test_conn();
        assert!(matches!(create(&conn, "   "), Err(DbError::Invalid(_))));
    }

    #[test]
    fn add_appends_in_order_and_allows_duplicates() {
        let conn = test_conn();
        let (pid, _) = playlist_abcd(&conn);
        let a = crate::db::tracks::find_by_source(&conn, "test", "A").unwrap().unwrap();
        add_track(&conn, pid, a.id).unwrap();
        assert_eq!(order(&conn, pid), ["A", "B", "C", "D", "A"]);
        assert_eq!(get(&conn, pid).unwrap().unwrap().track_count, 5);
    }

    #[test]
    fn add_to_missing_playlist_is_not_found() {
        let conn = test_conn();
        let t = sample(&conn, "x", "X");
        assert!(matches!(add_track(&conn, 42, t.id), Err(DbError::NotFound(_))));
    }

    #[test]
    fn remove_closes_the_gap() {
        let conn = test_conn();
        let (pid, e) = playlist_abcd(&conn);
        remove_entry(&conn, e[1]).unwrap();
        assert_eq!(order(&conn, pid), ["A", "C", "D"]);
        assert!(matches!(remove_entry(&conn, e[1]), Err(DbError::NotFound(_))));
    }

    #[test]
    fn move_down_up_and_clamped() {
        let conn = test_conn();
        let (pid, e) = playlist_abcd(&conn);
        move_entry(&conn, e[0], 2).unwrap(); // A down to index 2
        assert_eq!(order(&conn, pid), ["B", "C", "A", "D"]);
        move_entry(&conn, e[3], 0).unwrap(); // D up to the top
        assert_eq!(order(&conn, pid), ["D", "B", "C", "A"]);
        move_entry(&conn, e[1], 99).unwrap(); // past the end: clamps to last
        assert_eq!(order(&conn, pid), ["D", "C", "A", "B"]);
        move_entry(&conn, e[2], -5).unwrap(); // before the start: clamps to first
        assert_eq!(order(&conn, pid), ["C", "D", "A", "B"]);
        move_entry(&conn, e[2], 0).unwrap(); // no-op
        assert_eq!(order(&conn, pid), ["C", "D", "A", "B"]);
    }

    #[test]
    fn deleting_playlist_removes_entries_but_keeps_tracks() {
        let conn = test_conn();
        let (pid, _) = playlist_abcd(&conn);
        delete(&conn, pid).unwrap();
        let entries: i64 = conn.query_row("SELECT COUNT(*) FROM playlist_tracks", [], |r| r.get(0)).unwrap();
        let tracks: i64 = conn.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!((entries, tracks), (0, 4));
    }

    #[test]
    fn deleting_a_track_removes_every_copy_and_keeps_positions_contiguous() {
        let conn = test_conn();
        let (pid, _) = playlist_abcd(&conn);
        let b = crate::db::tracks::find_by_source(&conn, "test", "B").unwrap().unwrap();
        add_track(&conn, pid, b.id).unwrap(); // A B C D B
        let e = sample(&conn, "E", "E");
        add_track(&conn, pid, e.id).unwrap(); // A B C D B E

        crate::db::tracks::delete_track(&conn, b.id).unwrap();
        assert_eq!(order(&conn, pid), ["A", "C", "D", "E"]);
    }
}
