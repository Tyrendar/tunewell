//! Tracks, plus the artists and albums they reference.

use super::models::{NewTrack, Track};
use super::{atomic, normalize_key, now_ms, DbError, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};

/// Track columns (artist/album names joined in). Other repositories compose
/// `SELECT {TRACK_FIELDS}, <extra> FROM {TRACK_FROM} JOIN ...` and map rows
/// with [`map_track`]; their extra columns start at [`TRACK_COLUMNS`].
pub(crate) const TRACK_FIELDS: &str = "
    t.id, t.source, t.source_id, t.title,
    t.artist_id, ar.name, t.album_id, al.title,
    t.duration_ms, t.artwork_url, t.source_url,
    t.created_at, t.last_played_at, t.play_count, t.library_added_at, t.thumbnail_url";

pub(crate) const TRACK_FROM: &str = "
    tracks t
    LEFT JOIN artists ar ON ar.id = t.artist_id
    LEFT JOIN albums  al ON al.id = t.album_id";

/// Number of columns in [`TRACK_FIELDS`].
pub(crate) const TRACK_COLUMNS: usize = 16;

pub(crate) fn map_track(row: &Row) -> rusqlite::Result<Track> {
    Ok(Track {
        id: row.get(0)?,
        source: row.get(1)?,
        source_id: row.get(2)?,
        title: row.get(3)?,
        artist_id: row.get(4)?,
        artist_name: row.get(5)?,
        album_id: row.get(6)?,
        album_title: row.get(7)?,
        duration_ms: row.get(8)?,
        artwork_url: row.get(9)?,
        source_url: row.get(10)?,
        created_at: row.get(11)?,
        last_played_at: row.get(12)?,
        play_count: row.get(13)?,
        library_added_at: row.get(14)?,
        thumbnail_url: row.get(15)?,
    })
}

/// Returns the id of the artist with this (normalized) name, creating it if needed.
pub fn get_or_create_artist(conn: &Connection, name: &str) -> Result<i64> {
    let name = name.trim();
    if name.is_empty() {
        return Err(DbError::Invalid("artist name is empty"));
    }
    let key = normalize_key(name);
    conn.execute(
        "INSERT OR IGNORE INTO artists (name, name_key, created_at) VALUES (?1, ?2, ?3)",
        params![name, key, now_ms()],
    )?;
    Ok(conn.query_row("SELECT id FROM artists WHERE name_key = ?1", [key], |r| r.get(0))?)
}

/// Returns the id of the album with this title by this artist, creating it if needed.
pub fn get_or_create_album(conn: &Connection, title: &str, artist_id: Option<i64>) -> Result<i64> {
    let title = title.trim();
    if title.is_empty() {
        return Err(DbError::Invalid("album title is empty"));
    }
    let key = normalize_key(title);
    conn.execute(
        "INSERT OR IGNORE INTO albums (title, title_key, artist_id, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![title, key, artist_id, now_ms()],
    )?;
    Ok(conn.query_row(
        "SELECT id FROM albums WHERE COALESCE(artist_id, 0) = COALESCE(?1, 0) AND title_key = ?2",
        params![artist_id, key],
        |r| r.get(0),
    )?)
}

/// Inserts a track, or refreshes its metadata if (source, source_id) already exists.
/// A refresh keeps existing values where the new data is missing, and never
/// touches created_at, play_count or last_played_at.
pub fn upsert_track(conn: &Connection, new: &NewTrack) -> Result<Track> {
    if new.source.trim().is_empty() || new.source_id.trim().is_empty() {
        return Err(DbError::Invalid("track source and source id are required"));
    }
    if new.title.trim().is_empty() {
        return Err(DbError::Invalid("track title is empty"));
    }

    atomic(conn, |tx| {
        let artist_id = match non_blank(&new.artist) {
            Some(name) => Some(get_or_create_artist(&tx, name)?),
            None => None,
        };
        let album_id = match non_blank(&new.album) {
            Some(title) => Some(get_or_create_album(&tx, title, artist_id)?),
            None => None,
        };
        let id: i64 = tx.query_row(
            "INSERT INTO tracks (source, source_id, title, artist_id, album_id,
                                 duration_ms, artwork_url, source_url, created_at, thumbnail_url)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT (source, source_id) DO UPDATE SET
                 title       = excluded.title,
                 artist_id   = COALESCE(excluded.artist_id,   tracks.artist_id),
                 album_id    = COALESCE(excluded.album_id,    tracks.album_id),
                 duration_ms = COALESCE(excluded.duration_ms, tracks.duration_ms),
                 artwork_url = COALESCE(excluded.artwork_url, tracks.artwork_url),
                 thumbnail_url = COALESCE(excluded.thumbnail_url, tracks.thumbnail_url),
                 source_url  = COALESCE(excluded.source_url,  tracks.source_url)
             RETURNING id",
            params![
                new.source.trim(),
                new.source_id.trim(),
                new.title.trim(),
                artist_id,
                album_id,
                new.duration_ms,
                new.artwork_url,
                new.source_url,
                now_ms(),
                new.thumbnail_url
            ],
            |r| r.get(0),
        )?;
        get_track(tx, id)?.ok_or(DbError::NotFound("track"))
    })
}

pub fn get_track(conn: &Connection, id: i64) -> Result<Option<Track>> {
    let sql = format!("SELECT {TRACK_FIELDS} FROM {TRACK_FROM} WHERE t.id = ?1");
    Ok(conn.query_row(&sql, [id], map_track).optional()?)
}

pub fn find_by_source(conn: &Connection, source: &str, source_id: &str) -> Result<Option<Track>> {
    let sql = format!("SELECT {TRACK_FIELDS} FROM {TRACK_FROM} WHERE t.source = ?1 AND t.source_id = ?2");
    Ok(conn.query_row(&sql, params![source, source_id], map_track).optional()?)
}

/// Counts one completed play. (What counts as "played" is decided by the caller; see Step 11.)
pub fn record_play(conn: &Connection, id: i64, played_at: i64) -> Result<()> {
    let changed = conn.execute(
        "UPDATE tracks SET play_count = play_count + 1, last_played_at = ?2 WHERE id = ?1",
        params![id, played_at],
    )?;
    if changed == 0 {
        return Err(DbError::NotFound("track"));
    }
    Ok(())
}

/// Puts a track in the library (keeping the original date if it's already there).
pub fn add_to_library(conn: &Connection, id: i64, at: i64) -> Result<()> {
    let changed = conn.execute(
        "UPDATE tracks SET library_added_at = COALESCE(library_added_at, ?2) WHERE id = ?1",
        params![id, at],
    )?;
    if changed == 0 {
        return Err(DbError::NotFound("track"));
    }
    Ok(())
}

/// Takes a track out of the library. The row stays (favorites, playlists and
/// history may still use it), and so do its play statistics.
pub fn remove_from_library(conn: &Connection, id: i64) -> Result<()> {
    if conn.execute("UPDATE tracks SET library_added_at = NULL WHERE id = ?1", [id])? == 0 {
        return Err(DbError::NotFound("track"));
    }
    Ok(())
}

/// The library views.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LibraryOrder {
    /// Played tracks, most recent first.
    RecentlyPlayed,
    /// Newest additions first.
    RecentlyAdded,
    /// Most plays first (ties: most recently played).
    MostPlayed,
}

pub fn library(conn: &Connection, order: LibraryOrder, limit: i64) -> Result<Vec<Track>> {
    let clause = match order {
        LibraryOrder::RecentlyPlayed => "t.last_played_at IS NOT NULL ORDER BY t.last_played_at DESC, t.id DESC",
        LibraryOrder::RecentlyAdded => "1 ORDER BY t.library_added_at DESC, t.id DESC",
        LibraryOrder::MostPlayed => "t.play_count > 0 ORDER BY t.play_count DESC, t.last_played_at DESC, t.id DESC",
    };
    let sql = format!("SELECT {TRACK_FIELDS} FROM {TRACK_FROM} WHERE t.library_added_at IS NOT NULL AND {clause} LIMIT ?1");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([limit], map_track)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Library tracks by number of plays recorded in history since `since`.
/// `play_count` in the result is the count within that period.
pub fn most_played_since(conn: &Connection, since: i64, limit: i64) -> Result<Vec<Track>> {
    // Uses the (started_at, track_id) index: only the period's listens are read, from the index alone.
    // (A count-first subquery looks cheaper but made SQLite scan every listen; measured in db/perf.rs.)
    let fields = TRACK_FIELDS.replace("t.play_count", "COUNT(h.id)");
    let sql = format!(
        "SELECT {fields} FROM {TRACK_FROM}
         JOIN play_history h ON h.track_id = t.id
         WHERE t.library_added_at IS NOT NULL AND h.started_at >= ?1
         GROUP BY t.id
         ORDER BY COUNT(h.id) DESC, MAX(h.started_at) DESC, t.id DESC
         LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![since, limit], map_track)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Fills in both artwork sizes for tracks of `source` saved before there were two
/// (`sizes` turns the stored URL into small/large). Returns how many were updated.
pub fn backfill_artwork_sizes(
    conn: &Connection,
    source: &str,
    sizes: impl Fn(&str) -> crate::source::ArtworkUrls,
) -> Result<usize> {
    atomic(conn, |tx| {
        let mut stmt = tx.prepare(
            "SELECT id, artwork_url FROM tracks WHERE source = ?1 AND thumbnail_url IS NULL AND artwork_url IS NOT NULL",
        )?;
        let rows: Vec<(i64, String)> =
            stmt.query_map([source], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for (id, url) in &rows {
            let urls = sizes(url);
            tx.execute(
                "UPDATE tracks SET artwork_url = ?2, thumbnail_url = ?3 WHERE id = ?1",
                params![id, urls.large, urls.small],
            )?;
        }
        Ok(rows.len())
    })
}

/// Deletes a track. Favorites, playlist entries, history and cache rows go with it (ON DELETE CASCADE).
pub fn delete_track(conn: &Connection, id: i64) -> Result<bool> {
    Ok(conn.execute("DELETE FROM tracks WHERE id = ?1", [id])? > 0)
}

fn non_blank(value: &Option<String>) -> Option<&str> {
    value.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Shared fixture for repository tests.
#[cfg(test)]
pub(crate) fn sample(conn: &Connection, source_id: &str, title: &str) -> Track {
    upsert_track(
        conn,
        &NewTrack {
            source: "test".into(),
            source_id: source_id.into(),
            title: title.into(),
            artist: Some("Test Artist".into()),
            duration_ms: Some(200_000),
            ..Default::default()
        },
    )
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_conn;

    fn karma_police() -> NewTrack {
        NewTrack {
            source: "youtube".into(),
            source_id: "abc123".into(),
            title: "Karma Police".into(),
            artist: Some("Radiohead".into()),
            album: Some("OK Computer".into()),
            duration_ms: Some(261_000),
            artwork_url: Some("https://example.com/a.jpg".into()),
            thumbnail_url: Some("https://example.com/a-small.jpg".into()),
            source_url: Some("https://example.com/watch?v=abc123".into()),
        }
    }

    #[test]
    fn insert_and_read_back_with_joined_names() {
        let conn = test_conn();
        let t = upsert_track(&conn, &karma_police()).unwrap();
        assert_eq!(t.title, "Karma Police");
        assert_eq!(t.artist_name.as_deref(), Some("Radiohead"));
        assert_eq!(t.album_title.as_deref(), Some("OK Computer"));
        assert_eq!(t.duration_ms, Some(261_000));
        assert_eq!(t.play_count, 0);
        assert_eq!(get_track(&conn, t.id).unwrap(), Some(t.clone()));
        assert_eq!(find_by_source(&conn, "youtube", "abc123").unwrap(), Some(t));
        assert_eq!(find_by_source(&conn, "youtube", "nope").unwrap(), None);
    }

    #[test]
    fn upsert_refreshes_metadata_but_keeps_stats_and_missing_fields() {
        let conn = test_conn();
        let first = upsert_track(&conn, &karma_police()).unwrap();
        record_play(&conn, first.id, 1_000).unwrap();

        let refreshed = upsert_track(
            &conn,
            &NewTrack {
                title: "Karma Police (Remastered)".into(),
                artist: None, // missing in the new data: keep the old artist
                artwork_url: None,
                ..karma_police()
            },
        )
        .unwrap();

        assert_eq!(refreshed.id, first.id, "same source+id must be the same row");
        assert_eq!(refreshed.title, "Karma Police (Remastered)");
        assert_eq!(refreshed.artist_name.as_deref(), Some("Radiohead"));
        assert_eq!(refreshed.artwork_url, first.artwork_url);
        assert_eq!(refreshed.play_count, 1);
        assert_eq!(refreshed.last_played_at, Some(1_000));
        assert_eq!(refreshed.created_at, first.created_at);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn same_source_id_from_different_sources_are_different_tracks() {
        let conn = test_conn();
        let a = upsert_track(&conn, &karma_police()).unwrap();
        let b = upsert_track(&conn, &NewTrack { source: "other".into(), ..karma_police() }).unwrap();
        assert_ne!(a.id, b.id);
    }

    #[test]
    fn artists_and_albums_are_deduplicated_by_normalized_name() {
        let conn = test_conn();
        let a1 = get_or_create_artist(&conn, "Radiohead").unwrap();
        let a2 = get_or_create_artist(&conn, "  radiohead ").unwrap();
        assert_eq!(a1, a2);

        let al1 = get_or_create_album(&conn, "OK Computer", Some(a1)).unwrap();
        let al2 = get_or_create_album(&conn, "ok  computer", Some(a1)).unwrap();
        assert_eq!(al1, al2);

        // Albums without an artist must de-duplicate too (the COALESCE index).
        let n1 = get_or_create_album(&conn, "Singles", None).unwrap();
        let n2 = get_or_create_album(&conn, "Singles", None).unwrap();
        assert_eq!(n1, n2);
        assert_ne!(n1, al1);
    }

    #[test]
    fn rejects_blank_required_fields() {
        let conn = test_conn();
        let blank_title = NewTrack { title: "  ".into(), ..karma_police() };
        assert!(matches!(upsert_track(&conn, &blank_title), Err(DbError::Invalid(_))));
        let blank_id = NewTrack { source_id: "".into(), ..karma_police() };
        assert!(matches!(upsert_track(&conn, &blank_id), Err(DbError::Invalid(_))));
    }

    #[test]
    fn blank_artist_is_stored_as_no_artist() {
        let conn = test_conn();
        let t = upsert_track(&conn, &NewTrack { artist: Some("   ".into()), ..karma_police() }).unwrap();
        assert_eq!(t.artist_id, None);
    }

    #[test]
    fn library_membership_add_keep_date_remove_and_readd() {
        let conn = test_conn();
        let t = upsert_track(&conn, &karma_police()).unwrap();
        assert_eq!(t.library_added_at, None, "saving metadata alone doesn't add to the library");

        add_to_library(&conn, t.id, 100).unwrap();
        add_to_library(&conn, t.id, 200).unwrap(); // already in: keeps the first date
        assert_eq!(get_track(&conn, t.id).unwrap().unwrap().library_added_at, Some(100));

        record_play(&conn, t.id, 150).unwrap();
        remove_from_library(&conn, t.id).unwrap();
        let removed = get_track(&conn, t.id).unwrap().unwrap();
        assert_eq!((removed.library_added_at, removed.play_count), (None, 1), "stats survive removal");

        add_to_library(&conn, t.id, 300).unwrap();
        assert_eq!(get_track(&conn, t.id).unwrap().unwrap().library_added_at, Some(300), "re-added = newly added");

        assert!(matches!(add_to_library(&conn, 999, 1), Err(DbError::NotFound(_))));
        assert!(matches!(remove_from_library(&conn, 999), Err(DbError::NotFound(_))));
    }

    #[test]
    fn library_views_order_and_filter() {
        let conn = test_conn();
        let make = |id: &str, added: i64| {
            let t = sample(&conn, id, id);
            add_to_library(&conn, t.id, added).unwrap();
            t.id
        };
        let (a, b, c) = (make("a", 10), make("b", 20), make("c", 30));
        let outside = sample(&conn, "x", "x").id; // never added
        for (id, at) in [(a, 100), (a, 110), (a, 120), (b, 130), (outside, 500)] {
            record_play(&conn, id, at).unwrap();
        }
        let titles = |order| -> Vec<String> { library(&conn, order, 10).unwrap().into_iter().map(|t| t.title).collect() };

        assert_eq!(titles(LibraryOrder::RecentlyAdded), ["c", "b", "a"]);
        assert_eq!(titles(LibraryOrder::RecentlyPlayed), ["b", "a"], "unplayed c is absent; x isn't in the library");
        assert_eq!(titles(LibraryOrder::MostPlayed), ["a", "b"]);
        assert_eq!(library(&conn, LibraryOrder::RecentlyAdded, 2).unwrap().len(), 2, "limit");

        remove_from_library(&conn, a).unwrap();
        assert_eq!(titles(LibraryOrder::MostPlayed), ["b"]);
        let _ = c;
    }

    #[test]
    fn most_played_in_a_period_counts_history_not_all_time_totals() {
        let conn = test_conn();
        let add = |id: &str| {
            let t = sample(&conn, id, id);
            add_to_library(&conn, t.id, 1).unwrap();
            t.id
        };
        let (a, b) = (add("a"), add("b"));
        record_play(&conn, a, 1).unwrap(); // lots of old plays, no recent history
        record_play(&conn, a, 1).unwrap();
        record_play(&conn, a, 1).unwrap();
        for at in [1000, 1100] {
            crate::db::history::start(&conn, b, at).unwrap();
        }
        crate::db::history::start(&conn, a, 50).unwrap(); // before the period

        let recent = most_played_since(&conn, 500, 10).unwrap();
        assert_eq!(recent.iter().map(|t| (t.title.as_str(), t.play_count)).collect::<Vec<_>>(), [("b", 2)]);
    }

    #[test]
    fn backfill_fills_both_sizes_once_and_only_for_that_source() {
        let conn = test_conn();
        let new = |source: &str, id: &str, art: Option<&str>| {
            upsert_track(
                &conn,
                &NewTrack {
                    source: source.into(),
                    source_id: id.into(),
                    title: id.into(),
                    artwork_url: art.map(String::from),
                    ..Default::default()
                },
            )
            .unwrap()
            .id
        };
        let a = new("youtube", "a", Some("img-a"));
        let none = new("youtube", "b", None);
        let other = new("other", "c", Some("img-c"));
        let sizes = |u: &str| crate::source::ArtworkUrls { small: format!("{u}-small"), large: format!("{u}-large") };

        assert_eq!(backfill_artwork_sizes(&conn, "youtube", sizes).unwrap(), 1);
        let t = get_track(&conn, a).unwrap().unwrap();
        assert_eq!((t.artwork_url.as_deref(), t.thumbnail_url.as_deref()), (Some("img-a-large"), Some("img-a-small")));
        assert_eq!(get_track(&conn, none).unwrap().unwrap().thumbnail_url, None);
        assert_eq!(get_track(&conn, other).unwrap().unwrap().thumbnail_url, None, "other sources untouched");
        assert_eq!(backfill_artwork_sizes(&conn, "youtube", sizes).unwrap(), 0, "runs once");
    }

    #[test]
    fn record_play_on_missing_track_is_not_found() {
        let conn = test_conn();
        assert!(matches!(record_play(&conn, 999, 1), Err(DbError::NotFound(_))));
    }

    #[test]
    fn delete_cascades_to_dependent_rows() {
        let conn = test_conn();
        let t = upsert_track(&conn, &karma_police()).unwrap();
        conn.execute("INSERT INTO favorites (track_id, created_at) VALUES (?1, 1)", [t.id]).unwrap();
        conn.execute("INSERT INTO play_history (track_id, started_at) VALUES (?1, 1)", [t.id]).unwrap();

        assert!(delete_track(&conn, t.id).unwrap());
        assert!(!delete_track(&conn, t.id).unwrap(), "second delete finds nothing");
        for table in ["favorites", "play_history"] {
            let n: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{table} should be emptied by cascade");
        }
    }
}
