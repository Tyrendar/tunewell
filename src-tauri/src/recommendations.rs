//! Listening signals for recommendations: one row per song with any sign of interest.
//! Only actual listening counts (plays, completion, skips, favorites, playlist additions);
//! whether a song happens to be cached says nothing about liking it and isn't used.
//! Songs the person left out of their taste profile (one by one, or a whole playlist) come
//! back marked `excluded`: the profile leaves them out and recommends nothing like them.

use crate::db::models::{NewTrack, Track};
use crate::db::tracks::{map_track, TRACK_COLUMNS, TRACK_FIELDS, TRACK_FROM};
use crate::db::{self, atomic, tracks, DbError};
use crate::source::SourceTrack;
use rusqlite::{params, Connection};
use serde::Serialize;

/// Songs returned at most (the most-listened first).
pub const MAX_SIGNALS: i64 = 5000;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackSignals {
    pub track: Track,
    /// Plays recorded in history (counted listens).
    pub plays: i64,
    /// All-time plays, including ones from before history was kept.
    pub total_plays: i64,
    pub completed_plays: i64,
    /// Average share of the song heard per play (0..1), if its length is known.
    pub avg_completion: Option<f64>,
    /// Plays in the last 30 days.
    pub recent_plays: i64,
    pub skips: i64,
    pub last_skipped_at: Option<i64>,
    pub favorite: bool,
    /// Times added to playlists by hand (imports not counted here).
    pub playlist_adds: i64,
    /// Times included by importing a playlist (a weaker signal).
    pub imported_adds: i64,
    /// Left out of the taste profile (itself, or a playlist it's in).
    pub excluded: bool,
}

/// What's left out of the taste profile.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exclusions {
    pub playlist_ids: Vec<i64>,
    /// Songs left out one by one, most recently first.
    pub tracks: Vec<Track>,
}

pub fn exclusions(conn: &Connection) -> db::Result<Exclusions> {
    let mut stmt = conn.prepare("SELECT id FROM playlists WHERE taste_excluded = 1 ORDER BY id")?;
    let playlist_ids = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let sql = format!(
        "SELECT {TRACK_FIELDS} FROM {TRACK_FROM} JOIN taste_excluded_tracks x ON x.track_id = t.id ORDER BY x.excluded_at DESC, t.id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let tracks = stmt.query_map([], map_track)?.collect::<rusqlite::Result<_>>()?;
    Ok(Exclusions { playlist_ids, tracks })
}

/// Leaves a song out of the taste profile (or takes it back in), saving its details if needed.
pub fn set_track_excluded(conn: &Connection, track: &SourceTrack, excluded: bool, at: i64) -> db::Result<()> {
    atomic(conn, |tx| {
        let saved = tracks::upsert_track(tx, &NewTrack::from(track))?;
        if excluded {
            tx.execute(
                "INSERT INTO taste_excluded_tracks (track_id, excluded_at) VALUES (?1, ?2)
                 ON CONFLICT (track_id) DO UPDATE SET excluded_at = excluded.excluded_at",
                params![saved.id, at],
            )?;
        } else {
            tx.execute("DELETE FROM taste_excluded_tracks WHERE track_id = ?1", [saved.id])?;
        }
        Ok(())
    })
}

/// Leaves a playlist's songs out of the taste profile (or takes them back in).
pub fn set_playlist_excluded(conn: &Connection, playlist_id: i64, excluded: bool) -> db::Result<()> {
    if conn.execute("UPDATE playlists SET taste_excluded = ?2 WHERE id = ?1", params![playlist_id, excluded])? == 0 {
        return Err(DbError::NotFound("playlist"));
    }
    Ok(())
}

/// Kinds of intent recorded (anything else is refused).
pub const INTENTS: &[&str] = &["search_play", "play_next", "queue_add"];

/// You searched for this song and played it, or queued it yourself: saved with its details if needed.
pub fn record_intent(conn: &Connection, track: &SourceTrack, kind: &str, at: i64) -> db::Result<()> {
    if !INTENTS.contains(&kind) {
        return Err(DbError::Invalid("unknown intent"));
    }
    atomic(conn, |tx| {
        let saved = tracks::upsert_track(tx, &NewTrack::from(track))?;
        tx.execute("INSERT INTO taste_intents (track_id, kind, at) VALUES (?1, ?2, ?3)", params![saved.id, kind, at])?;
        Ok(())
    })
}

/// One listen, skip, favourite, playlist addition or intent, when it happened.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasteEvent {
    pub track_id: i64,
    pub at: i64,
    /// play: listened ms; skip: listened ms before leaving; others: 0.
    pub listened_ms: i64,
    /// play: heard to the end. add: imported with a playlist.
    pub flag: bool,
    /// intents: search_play, play_next, queue_add.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// Everything the taste profile is made of, with times: the songs (as `signals` describes them,
/// including what's left out), and every event, oldest first. Lets the app weigh recent
/// listening more, tell quick skips from late ones, and work out the profile as it was at any
/// past moment (to measure how well it predicts what you play next).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasteEvents {
    pub signals: Vec<TrackSignals>,
    pub plays: Vec<TasteEvent>,
    pub skips: Vec<TasteEvent>,
    pub favorites: Vec<TasteEvent>,
    pub adds: Vec<TasteEvent>,
    pub intents: Vec<TasteEvent>,
}

/// Events kept per kind at most (the latest).
const MAX_EVENTS: i64 = 20_000;

pub fn taste_events(conn: &Connection, now: i64) -> db::Result<TasteEvents> {
    let events = |sql: &str| -> db::Result<Vec<TasteEvent>> {
        let mut stmt = conn.prepare(&format!("SELECT * FROM ({sql} ORDER BY at DESC LIMIT ?1) ORDER BY at"))?;
        let rows = stmt.query_map([MAX_EVENTS], |r| {
            Ok(TasteEvent { track_id: r.get(0)?, at: r.get(1)?, listened_ms: r.get(2)?, flag: r.get(3)?, kind: r.get(4)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    };
    Ok(TasteEvents {
        signals: signals(conn, now)?,
        plays: events("SELECT track_id, started_at AS at, duration_played_ms, completed_at IS NOT NULL, NULL FROM play_history")?,
        skips: events("SELECT track_id, at, listened_ms, 0, NULL FROM skips")?,
        favorites: events("SELECT track_id, created_at AS at, 0, 0, NULL FROM favorites")?,
        adds: events(
            "SELECT pt.track_id, pt.added_at AS at, 0, pt.origin_id IS NOT NULL, NULL FROM playlist_tracks pt
             JOIN playlists p ON p.id = pt.playlist_id WHERE p.taste_excluded = 0",
        )?,
        intents: events("SELECT track_id, at, 0, 0, kind FROM taste_intents")?,
    })
}

pub fn record_skip(conn: &Connection, track_id: i64, listened_ms: i64, at: i64) -> db::Result<()> {
    if listened_ms < 0 {
        return Err(DbError::Invalid("negative listening time"));
    }
    conn.execute(
        "INSERT INTO skips (track_id, at, listened_ms) VALUES (?1, ?2, ?3)",
        params![track_id, at, listened_ms],
    )?;
    Ok(())
}

pub fn signals(conn: &Connection, now: i64) -> db::Result<Vec<TrackSignals>> {
    let sql = format!(
        "SELECT * FROM (
           SELECT {TRACK_FIELDS},
             (SELECT COUNT(*) FROM play_history h WHERE h.track_id = t.id) AS plays,
             (SELECT COUNT(*) FROM play_history h WHERE h.track_id = t.id AND h.completed_at IS NOT NULL) AS completed,
             (SELECT AVG(MIN(1.0, h.duration_played_ms * 1.0 / t.duration_ms)) FROM play_history h
                WHERE h.track_id = t.id AND t.duration_ms > 0) AS completion,
             (SELECT COUNT(*) FROM play_history h WHERE h.track_id = t.id AND h.started_at >= ?1) AS recent,
             (SELECT COUNT(*) FROM skips s WHERE s.track_id = t.id) AS skip_count,
             (SELECT MAX(s.at) FROM skips s WHERE s.track_id = t.id) AS last_skip,
             EXISTS (SELECT 1 FROM favorites f WHERE f.track_id = t.id) AS favorite,
             (SELECT COUNT(*) FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
                WHERE pt.track_id = t.id AND pt.origin_id IS NULL AND p.taste_excluded = 0) AS added,
             (SELECT COUNT(*) FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
                WHERE pt.track_id = t.id AND pt.origin_id IS NOT NULL AND p.taste_excluded = 0) AS imported,
             -- Left out by hand; or only in left-out playlists (a song also in another
             -- playlist, or a favorite, still counts, minus the left-out playlists).
             (EXISTS (SELECT 1 FROM taste_excluded_tracks x WHERE x.track_id = t.id)
               OR (EXISTS (SELECT 1 FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
                           WHERE pt.track_id = t.id AND p.taste_excluded = 1)
                   AND NOT EXISTS (SELECT 1 FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
                                   WHERE pt.track_id = t.id AND p.taste_excluded = 0)
                   AND NOT EXISTS (SELECT 1 FROM favorites f WHERE f.track_id = t.id))) AS excluded
           FROM {TRACK_FROM}
         )
         WHERE play_count > 0 OR skip_count > 0 OR favorite OR added > 0 OR imported > 0 OR excluded
         ORDER BY play_count DESC, favorite DESC, added DESC
         LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![now - 30 * DAY_MS, MAX_SIGNALS], |row| {
        let track = map_track(row)?;
        let c = TRACK_COLUMNS;
        Ok(TrackSignals {
            total_plays: track.play_count,
            track,
            plays: row.get(c)?,
            completed_plays: row.get(c + 1)?,
            avg_completion: row.get(c + 2)?,
            recent_plays: row.get(c + 3)?,
            skips: row.get(c + 4)?,
            last_skipped_at: row.get(c + 5)?,
            favorite: row.get(c + 6)?,
            playlist_adds: row.get(c + 7)?,
            imported_adds: row.get(c + 8)?,
            excluded: row.get(c + 9)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::NewTrack;
    use crate::db::{cache, favorites, history, playlists, test_conn, tracks};

    fn song(conn: &Connection, id: &str, duration_ms: i64) -> i64 {
        tracks::upsert_track(conn, &NewTrack { source: "youtube".into(), source_id: id.into(), title: id.into(), duration_ms: Some(duration_ms), ..Default::default() })
            .unwrap()
            .id
    }

    #[test]
    fn taste_events_list_everything_with_times_oldest_first() {
        let conn = test_conn();
        let now = 100 * DAY_MS;
        let a = song(&conn, "a", 200_000);
        for (at, heard, done) in [(now - DAY_MS, 200_000, true), (now - 40 * DAY_MS, 100_000, false)] {
            tracks::record_play(&conn, a, at).unwrap();
            let h = history::start(&conn, a, at).unwrap();
            history::finish(&conn, h, done.then_some(at + heard), heard).unwrap();
        }
        record_skip(&conn, a, 4_000, now - 2 * DAY_MS).unwrap();
        favorites::add_at(&conn, a, now - 3 * DAY_MS).unwrap();
        let track: SourceTrack = serde_json::from_value(serde_json::json!({ "source": "youtube", "sourceId": "a", "title": "a", "artist": null, "album": null, "durationMs": 200000, "artworkUrl": null, "sourceUrl": null })).unwrap();
        record_intent(&conn, &track, "search_play", now - 5 * DAY_MS).unwrap();
        assert!(record_intent(&conn, &track, "nonsense", now).is_err());

        let e = taste_events(&conn, now).unwrap();
        assert_eq!(e.signals.len(), 1);
        assert_eq!(e.plays.iter().map(|p| (p.at, p.listened_ms, p.flag)).collect::<Vec<_>>(), vec![(now - 40 * DAY_MS, 100_000, false), (now - DAY_MS, 200_000, true)]);
        assert_eq!((e.skips[0].listened_ms, e.favorites[0].at), (4_000, now - 3 * DAY_MS));
        assert_eq!(e.intents[0].kind.as_deref(), Some("search_play"));
        assert_eq!(e.intents[0].track_id, a, "the same song, not a second record");
    }

    #[test]
    fn every_kind_of_listening_signal_is_counted() {
        let conn = test_conn();
        let now = 100 * DAY_MS;
        let a = song(&conn, "a", 200_000);
        for (at, heard, done) in [(now - DAY_MS, 200_000, true), (now - 40 * DAY_MS, 100_000, false)] {
            tracks::record_play(&conn, a, at).unwrap();
            let h = history::start(&conn, a, at).unwrap();
            history::finish(&conn, h, done.then_some(at + heard), heard).unwrap();
        }
        favorites::add(&conn, a).unwrap();
        let p = playlists::create(&conn, "Mine").unwrap();
        playlists::add_track(&conn, p.id, a).unwrap();
        record_skip(&conn, a, 4_000, now).unwrap();

        let [s] = signals(&conn, now).unwrap().try_into().unwrap();
        assert_eq!((s.plays, s.total_plays, s.completed_plays, s.recent_plays), (2, 2, 1, 1));
        assert!((s.avg_completion.unwrap() - 0.75).abs() < 1e-9, "(1.0 + 0.5) / 2");
        assert_eq!((s.skips, s.last_skipped_at, s.favorite, s.playlist_adds, s.imported_adds), (1, Some(now), true, 1, 0));
    }

    #[test]
    fn imports_are_told_apart_from_songs_added_by_hand() {
        let conn = test_conn();
        let b = song(&conn, "b", 1);
        let p = playlists::create(&conn, "Imported").unwrap();
        playlists::replace_with_import(&conn, p.id, ("spotify", "x"), &[(b, Some("sp1"))], 1).unwrap();
        let [s] = signals(&conn, 1).unwrap().try_into().unwrap();
        assert_eq!((s.playlist_adds, s.imported_adds), (0, 1));
    }

    #[test]
    fn a_cached_song_is_not_a_preference() {
        let conn = test_conn();
        let c = song(&conn, "cached", 1);
        cache::put(&conn, &crate::db::models::CacheEntry {
            track_id: c, file_path: "/x".into(), size_bytes: 1, format: None, created_at: 1, last_accessed_at: 1,
        })
        .unwrap();
        assert!(signals(&conn, 1).unwrap().is_empty(), "downloaded but never listened to: no signal");
    }

    #[test]
    fn excluded_songs_and_playlists_are_marked_and_listed() {
        let conn = test_conn();
        let kept = song(&conn, "kept", 1);
        let lullaby = song(&conn, "lullaby", 1);
        favorites::add(&conn, kept).unwrap();
        let kids = playlists::create(&conn, "Kids").unwrap();
        playlists::add_track(&conn, kids.id, lullaby).unwrap();
        set_playlist_excluded(&conn, kids.id, true).unwrap();
        let one: SourceTrack = serde_json::from_value(serde_json::json!({
            "source": "youtube", "sourceId": "never-heard", "title": "Baby Shark", "artist": "Pinkfong",
            "album": null, "durationMs": null, "artworkUrl": null, "sourceUrl": null
        }))
        .unwrap();
        set_track_excluded(&conn, &one, true, 7).unwrap();

        // A song in a left-out playlist and in another: counts, without the left-out one.
        let both = song(&conn, "both", 1);
        playlists::add_track(&conn, kids.id, both).unwrap();
        let mine = playlists::create(&conn, "Mine").unwrap();
        playlists::add_track(&conn, mine.id, both).unwrap();
        let all = signals(&conn, 10).unwrap();
        let shared = all.iter().find(|s| s.track.source_id == "both").unwrap();
        assert_eq!((shared.excluded, shared.playlist_adds), (false, 1));
        let lullaby_signals = all.iter().find(|s| s.track.source_id == "lullaby").unwrap();
        assert_eq!(lullaby_signals.playlist_adds, 0, "left-out playlists aren't counted");

        let marked: Vec<(String, bool)> = all.into_iter().filter(|s| s.track.source_id != "both").map(|s| (s.track.source_id, s.excluded)).collect();
        assert_eq!(marked.len(), 3, "an excluded song comes back even without listening");
        assert!(marked.contains(&("kept".into(), false)));
        assert!(marked.contains(&("lullaby".into(), true)));
        assert!(marked.contains(&("never-heard".into(), true)));

        let ex = exclusions(&conn).unwrap();
        assert_eq!((ex.playlist_ids, ex.tracks.iter().map(|t| t.title.as_str()).collect::<Vec<_>>()), (vec![kids.id], vec!["Baby Shark"]));

        set_track_excluded(&conn, &one, false, 8).unwrap();
        set_playlist_excluded(&conn, kids.id, false).unwrap();
        assert!(signals(&conn, 10).unwrap().iter().all(|s| !s.excluded));
        assert_eq!(signals(&conn, 10).unwrap().iter().find(|s| s.track.source_id == "lullaby").unwrap().playlist_adds, 1);
        assert_eq!(exclusions(&conn).unwrap(), Exclusions { playlist_ids: vec![], tracks: vec![] });
        assert!(matches!(set_playlist_excluded(&conn, 999, true), Err(DbError::NotFound(_))));
    }

    #[test]
    fn skips_alone_are_kept_as_negative_signals_and_bad_input_refused() {
        let conn = test_conn();
        let d = song(&conn, "d", 1);
        record_skip(&conn, d, 2_000, 5).unwrap();
        let [s] = signals(&conn, 10).unwrap().try_into().unwrap();
        assert_eq!((s.plays, s.skips), (0, 1));
        assert!(record_skip(&conn, d, -1, 5).is_err());
    }
}
