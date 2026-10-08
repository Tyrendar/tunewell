//! Library operations behind the Tauri commands.

use crate::db::models::{FavoriteTrack, NewTrack, Track};
use crate::db::{self, atomic, favorites, history, tracks, DbError};
use serde::Serialize;
use crate::source::SourceTrack;
use rusqlite::Connection;

/// A track started playing: save (or refresh) its metadata and put it in the library.
pub fn track_started(conn: &Connection, track: &SourceTrack, at: i64) -> db::Result<Track> {
    atomic(conn, |tx| {
        let saved = tracks::upsert_track(&tx, &NewTrack::from(track))?;
        tracks::add_to_library(&tx, saved.id, at)?;
        tracks::get_track(tx, saved.id)?.ok_or(DbError::NotFound("track"))
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRecorded {
    pub track: Track,
    /// The history entry to keep updating while the song plays on.
    pub history_id: i64,
}

/// A play counted: bump the song's stats and start its history entry, together.
/// `started_at` is when playback began; `listened_ms` how much has been heard so far.
pub fn play_counted(
    conn: &Connection,
    track_id: i64,
    started_at: i64,
    listened_ms: i64,
    at: i64,
) -> db::Result<PlayRecorded> {
    atomic(conn, |tx| {
        tracks::record_play(tx, track_id, at)?;
        let history_id = history::start(tx, track_id, started_at)?;
        history::finish(tx, history_id, None, listened_ms)?;
        let track = tracks::get_track(tx, track_id)?.ok_or(DbError::NotFound("track"))?;
        Ok(PlayRecorded { track, history_id })
    })
}

/// Updates a history entry as listening continues; `completed_at` once the song played to its end.
pub fn listening_update(conn: &Connection, history_id: i64, listened_ms: i64, completed_at: Option<i64>) -> db::Result<()> {
    history::finish(conn, history_id, completed_at, listened_ms)
}

/// Favorite a song from anywhere (search, library, player): saves its details if
/// needed. Doesn't add it to the library; that stays "what you've played".
pub fn favorite(conn: &Connection, track: &SourceTrack, at: i64) -> db::Result<FavoriteTrack> {
    atomic(conn, |tx| {
        let saved = tracks::upsert_track(tx, &NewTrack::from(track))?;
        favorites::add_at(tx, saved.id, at)?;
        favorites::get(tx, saved.id)?.ok_or(DbError::NotFound("favorite"))
    })
}

/// Unfavorite by the song's source identity. Returns whether it was a favorite.
pub fn unfavorite(conn: &Connection, source: &str, source_id: &str) -> db::Result<bool> {
    match tracks::find_by_source(conn, source, source_id)? {
        Some(t) => favorites::remove(conn, t.id),
        None => Ok(false),
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_conn;

    fn song(id: &str, title: &str) -> SourceTrack {
        SourceTrack {
            source: "youtube".into(),
            source_id: id.into(),
            title: title.into(),
            artist: Some("Radiohead".into()),
            album: Some("OK Computer".into()),
            duration_ms: Some(262_000),
            artwork_url: Some("https://example.com/a.jpg".into()),
            thumbnail_url: None,
            artist_refs: Vec::new(),
            source_url: None,
        }
    }

    #[test]
    fn starting_a_track_saves_it_into_the_library() {
        let conn = test_conn();
        let t = track_started(&conn, &song("abc", "Karma Police"), 1000).unwrap();
        assert_eq!((t.title.as_str(), t.artist_name.as_deref()), ("Karma Police", Some("Radiohead")));
        assert_eq!((t.library_added_at, t.play_count), (Some(1000), 0), "starting isn't a play yet");
    }

    #[test]
    fn starting_again_refreshes_metadata_without_resetting_anything() {
        let conn = test_conn();
        let first = track_started(&conn, &song("abc", "Karma Police"), 1000).unwrap();
        play_counted(&conn, first.id, 1050, 30_000, 1100).unwrap();
        let again = track_started(&conn, &song("abc", "Karma Police (Remastered)"), 2000).unwrap();
        assert_eq!(again.id, first.id);
        assert_eq!(again.title, "Karma Police (Remastered)");
        assert_eq!((again.library_added_at, again.play_count, again.last_played_at), (Some(1000), 1, Some(1100)));
    }

    #[test]
    fn counting_a_play_updates_stats_and_starts_history() {
        let conn = test_conn();
        let t = track_started(&conn, &song("abc", "x"), 1).unwrap();
        let rec = play_counted(&conn, t.id, 100, 30_000, 130).unwrap();
        assert_eq!((rec.track.play_count, rec.track.last_played_at), (1, Some(130)));
        let entry = &history::recent(&conn, 1).unwrap()[0];
        assert_eq!((entry.id, entry.started_at, entry.completed_at, entry.duration_played_ms), (rec.history_id, 100, None, 30_000));
    }

    #[test]
    fn a_failed_count_leaves_no_trace() {
        let conn = test_conn();
        assert!(play_counted(&conn, 999, 1, 1, 1).is_err());
        assert!(history::recent(&conn, 10).unwrap().is_empty());
    }

    #[test]
    fn listening_updates_then_completion() {
        let conn = test_conn();
        let t = track_started(&conn, &song("abc", "x"), 1).unwrap();
        let rec = play_counted(&conn, t.id, 100, 30_000, 130).unwrap();
        listening_update(&conn, rec.history_id, 60_000, None).unwrap();
        listening_update(&conn, rec.history_id, 262_000, Some(362)).unwrap();
        let e = &history::recent(&conn, 1).unwrap()[0];
        assert_eq!((e.duration_played_ms, e.completed_at), (262_000, Some(362)));
        assert!(listening_update(&conn, 999, 1, None).is_err());
    }

    #[test]
    fn favoriting_an_unplayed_song_saves_it_but_not_into_the_library() {
        let conn = test_conn();
        let fav = favorite(&conn, &song("abc", "Karma Police"), 500).unwrap();
        assert_eq!(fav.track.title, "Karma Police");
        assert_eq!(fav.favorited_at, 500);
        assert_eq!(fav.track.library_added_at, None);
        assert_eq!(favorites::list(&conn).unwrap().len(), 1);
    }

    #[test]
    fn favoriting_twice_keeps_the_first_date_and_one_entry() {
        let conn = test_conn();
        favorite(&conn, &song("abc", "x"), 500).unwrap();
        let again = favorite(&conn, &song("abc", "x"), 900).unwrap();
        assert_eq!(again.favorited_at, 500);
        assert_eq!(favorites::list(&conn).unwrap().len(), 1);
    }

    #[test]
    fn unfavorite_by_source_identity() {
        let conn = test_conn();
        favorite(&conn, &song("abc", "x"), 1).unwrap();
        assert!(unfavorite(&conn, "youtube", "abc").unwrap());
        assert!(!unfavorite(&conn, "youtube", "abc").unwrap(), "already gone");
        assert!(!unfavorite(&conn, "youtube", "never-seen").unwrap());
        assert!(favorites::list(&conn).unwrap().is_empty());
    }

    #[test]
    fn library_and_favorites_are_independent() {
        let conn = test_conn();
        let played = track_started(&conn, &song("abc", "x"), 1).unwrap();
        favorite(&conn, &song("abc", "x"), 2).unwrap();
        tracks::remove_from_library(&conn, played.id).unwrap();
        assert_eq!(favorites::list(&conn).unwrap().len(), 1, "removing from library keeps the favorite");
        unfavorite(&conn, "youtube", "abc").unwrap();
        assert!(tracks::get_track(&conn, played.id).unwrap().unwrap().play_count == 0);
    }

    #[test]
    fn favorites_serialize_flat_with_their_date() {
        let conn = test_conn();
        let fav = favorite(&conn, &song("abc", "x"), 7).unwrap();
        let json = serde_json::to_value(&fav).unwrap();
        assert_eq!(json["favoritedAt"], 7);
        assert_eq!(json["sourceId"], "abc", "track fields at the top level");
    }

    #[test]
    fn serializes_for_the_ui_in_camel_case() {
        let conn = test_conn();
        let t = track_started(&conn, &song("abc", "x"), 1).unwrap();
        let json = serde_json::to_value(&t).unwrap();
        for key in ["sourceId", "artistName", "albumTitle", "durationMs", "playCount", "lastPlayedAt", "libraryAddedAt"] {
            assert!(json.get(key).is_some(), "missing {key}");
        }
    }
}
