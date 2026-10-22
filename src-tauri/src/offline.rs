//! Playlists (and Favorites) kept for offline listening: Android's Download. Their songs
//! are downloaded, including songs added later (from any device action: adding, importing
//! again, favoriting), and the cache never removes them. Removing a download stops that.

use crate::db::models::Track;
use crate::db::tracks::{map_track, TRACK_FIELDS, TRACK_FROM};
use crate::db::{self, favorites, playlists};
use crate::settings;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashSet;

/// Favorites' flag (playlists have a column).
pub const FAVORITES_KEY: &str = "offline.favorites";

/// A collection that can be kept offline: a playlist, or Favorites (`None`).
pub type Collection = Option<i64>;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub favorites: bool,
    pub playlist_ids: Vec<i64>,
}

pub fn kept(conn: &Connection) -> db::Result<Kept> {
    let mut stmt = conn.prepare("SELECT id FROM playlists WHERE keep_offline = 1 ORDER BY id")?;
    let playlist_ids = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(Kept { favorites: settings::get(conn, FAVORITES_KEY)?.as_deref() == Some("1"), playlist_ids })
}

pub fn set_kept(conn: &Connection, collection: Collection, keep: bool) -> db::Result<()> {
    match collection {
        None => settings::set(conn, FAVORITES_KEY, if keep { "1" } else { "0" }),
        Some(id) => {
            if conn.execute("UPDATE playlists SET keep_offline = ?2 WHERE id = ?1", params![id, keep])? == 0 {
                return Err(db::DbError::NotFound("playlist"));
            }
            Ok(())
        }
    }
}

/// A collection's songs, in its order.
pub fn tracks_of(conn: &Connection, collection: Collection) -> db::Result<Vec<Track>> {
    Ok(match collection {
        None => favorites::list(conn)?.into_iter().map(|f| f.track).collect(),
        Some(id) => playlists::entries(conn, id)?.into_iter().map(|e| e.track).collect(),
    })
}

/// Every song a kept collection holds (each once).
pub fn kept_tracks(conn: &Connection) -> db::Result<Vec<Track>> {
    let sql = format!(
        "SELECT {TRACK_FIELDS} FROM {TRACK_FROM}
         WHERE t.id IN (SELECT pt.track_id FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id WHERE p.keep_offline = 1)
            OR (?1 AND t.id IN (SELECT track_id FROM favorites))"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([kept(conn)?.favorites], map_track)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn kept_track_ids(conn: &Connection) -> db::Result<HashSet<i64>> {
    Ok(kept_tracks(conn)?.into_iter().map(|t| t.id).collect())
}

/// The kept collections (names) holding a song, besides `except` (if given).
pub fn keepers(conn: &Connection, track_id: i64, except: Option<Collection>) -> db::Result<Vec<String>> {
    let except_playlist = except.flatten();
    let mut stmt = conn.prepare(
        "SELECT DISTINCT p.name FROM playlists p JOIN playlist_tracks pt ON pt.playlist_id = p.id
         WHERE p.keep_offline = 1 AND pt.track_id = ?1 AND p.id IS NOT ?2 ORDER BY p.name",
    )?;
    let mut names: Vec<String> = stmt.query_map(params![track_id, except_playlist], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    if except != Some(None) && kept(conn)?.favorites && favorites::is_favorite(conn, track_id)? {
        names.insert(0, "Favorites".into());
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::NewTrack;
    use crate::db::{test_conn, tracks};

    fn song(conn: &Connection, id: &str) -> i64 {
        tracks::upsert_track(conn, &NewTrack { source: "youtube".into(), source_id: id.into(), title: id.into(), ..Default::default() }).unwrap().id
    }

    #[test]
    fn kept_collections_their_songs_and_who_keeps_a_song() {
        let conn = test_conn();
        let (a, b, c) = (song(&conn, "a"), song(&conn, "b"), song(&conn, "c"));
        let road = playlists::create(&conn, "Road trip").unwrap().id;
        let gym = playlists::create(&conn, "Gym").unwrap().id;
        playlists::add_track(&conn, road, a).unwrap();
        playlists::add_track(&conn, road, b).unwrap();
        playlists::add_track(&conn, gym, b).unwrap();
        favorites::add(&conn, c).unwrap();
        assert_eq!(kept(&conn).unwrap(), Kept { favorites: false, playlist_ids: vec![] });
        assert!(kept_tracks(&conn).unwrap().is_empty());

        set_kept(&conn, Some(road), true).unwrap();
        set_kept(&conn, Some(gym), true).unwrap();
        set_kept(&conn, None, true).unwrap();
        assert_eq!(kept(&conn).unwrap(), Kept { favorites: true, playlist_ids: vec![road, gym] });
        assert_eq!(kept_track_ids(&conn).unwrap(), [a, b, c].into_iter().collect());

        // b is also kept by Gym; a only by Road trip.
        assert_eq!(keepers(&conn, b, Some(Some(road))).unwrap(), vec!["Gym".to_string()]);
        assert!(keepers(&conn, a, Some(Some(road))).unwrap().is_empty());
        assert_eq!(keepers(&conn, c, Some(Some(road))).unwrap(), vec!["Favorites".to_string()]);
        assert!(keepers(&conn, c, Some(None)).unwrap().is_empty(), "Favorites doesn't keep a song from itself");
        assert_eq!(keepers(&conn, c, None).unwrap(), vec!["Favorites".to_string()]);
        assert_eq!(keepers(&conn, b, None).unwrap(), vec!["Gym".to_string(), "Road trip".to_string()]);

        set_kept(&conn, Some(gym), false).unwrap();
        set_kept(&conn, None, false).unwrap();
        assert_eq!(kept_track_ids(&conn).unwrap(), [a, b].into_iter().collect());
        assert_eq!(tracks_of(&conn, Some(road)).unwrap().iter().map(|t| t.id).collect::<Vec<_>>(), vec![a, b]);
        assert!(set_kept(&conn, Some(9999), true).is_err());
    }
}
