//! Playlist operations behind the Tauri commands.

use crate::db::models::{NewTrack, Playlist, PlaylistEntry, Track};
use crate::db::{self, atomic, playlists, tracks, DbError};
use crate::source::SourceTrack;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

const COVER_IMAGES: i64 = 4;

/// A playlist as listed on the Playlists page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    #[serde(flatten)]
    pub playlist: Playlist,
    /// Up to four distinct artwork images for a cover mosaic.
    pub cover_urls: Vec<String>,
}

/// A playlist with its songs, in order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetail {
    #[serde(flatten)]
    pub summary: PlaylistSummary,
    pub entries: Vec<PlaylistEntry>,
}

pub fn summaries(conn: &Connection) -> db::Result<Vec<PlaylistSummary>> {
    playlists::list(conn)?.into_iter().map(|p| summarize(conn, p)).collect()
}

pub fn detail(conn: &Connection, id: i64) -> db::Result<PlaylistDetail> {
    let playlist = playlists::get(conn, id)?.ok_or(DbError::NotFound("playlist"))?;
    Ok(PlaylistDetail { summary: summarize(conn, playlist)?, entries: playlists::entries(conn, id)? })
}

pub fn create(conn: &Connection, name: &str) -> db::Result<PlaylistSummary> {
    let playlist = playlists::create(conn, name)?;
    summarize(conn, playlist)
}

/// Adds a song (saving its details if needed; it doesn't join the library). Returns the updated playlist.
pub fn add_track(conn: &Connection, playlist_id: i64, track: &SourceTrack) -> db::Result<PlaylistSummary> {
    atomic(conn, |tx| {
        let saved = tracks::upsert_track(tx, &NewTrack::from(track))?;
        playlists::add_track(tx, playlist_id, saved.id)?;
        let playlist = playlists::get(tx, playlist_id)?.ok_or(DbError::NotFound("playlist"))?;
        summarize(tx, playlist)
    })
}

/// Largest import accepted in one go.
pub const MAX_IMPORT_ENTRIES: usize = 10_000;

/// One song of an imported playlist: the matched playable track, and the id the
/// importing source had for it (e.g. a Spotify track id).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportEntry {
    pub track: SourceTrack,
    pub origin_id: Option<String>,
}

/// A playlist to create (or update) from an import. The result is a normal local playlist;
/// the origin only remembers where it came from, so importing it again can update it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistImport {
    pub name: String,
    pub origin_source: String,
    pub origin_id: String,
    pub entries: Vec<ImportEntry>,
    /// Update this playlist (replacing its songs) instead of creating a new one.
    pub replace_playlist_id: Option<i64>,
    /// The playlist's own cover and description, if the source has them.
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

/// Creates (or updates) a playlist from an import, all at once: on any failure nothing changes.
pub fn import(conn: &Connection, imp: &PlaylistImport, at: i64) -> db::Result<PlaylistSummary> {
    if imp.origin_source.trim().is_empty() || imp.origin_id.trim().is_empty() {
        return Err(DbError::Invalid("import origin is missing"));
    }
    if imp.entries.len() > MAX_IMPORT_ENTRIES {
        return Err(DbError::Invalid("too many songs in one import"));
    }
    atomic(conn, |tx| {
        let id = match imp.replace_playlist_id {
            Some(id) => {
                playlists::rename(tx, id, &imp.name)?;
                id
            }
            None => playlists::create(tx, &imp.name)?.id,
        };
        let mut entries = Vec::with_capacity(imp.entries.len());
        for e in &imp.entries {
            let saved = tracks::upsert_track(tx, &NewTrack::from(&e.track))?;
            entries.push((saved.id, e.origin_id.as_deref()));
        }
        playlists::replace_with_import(tx, id, (&imp.origin_source, &imp.origin_id), &entries, at)?;
        let description = imp.description.as_deref().map(str::trim).filter(|d| !d.is_empty());
        playlists::set_cover_and_description(tx, id, imp.cover_url.as_deref(), description)?;
        let playlist = playlists::get(tx, id)?.ok_or(DbError::NotFound("playlist"))?;
        summarize(tx, playlist)
    })
}

/// A playlist imported earlier from the same origin, with what each of its songs was matched to.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousImport {
    #[serde(flatten)]
    pub summary: PlaylistSummary,
    pub matches: Vec<PreviousMatch>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousMatch {
    /// The importing source's id for the song.
    pub origin_id: String,
    pub track: Track,
}

pub fn previous_import(conn: &Connection, source: &str, origin_id: &str) -> db::Result<Option<PreviousImport>> {
    let Some(playlist) = playlists::find_by_origin(conn, source, origin_id)? else { return Ok(None) };
    let mut seen = std::collections::HashSet::new();
    let matches = playlists::entries(conn, playlist.id)?
        .into_iter()
        .filter_map(|e| Some(PreviousMatch { origin_id: e.origin_id?, track: e.track }))
        .filter(|m| seen.insert(m.origin_id.clone()))
        .collect();
    Ok(Some(PreviousImport { summary: summarize(conn, playlist)?, matches }))
}

fn summarize(conn: &Connection, playlist: Playlist) -> db::Result<PlaylistSummary> {
    let cover_urls = playlists::cover_artwork(conn, playlist.id, COVER_IMAGES)?;
    Ok(PlaylistSummary { playlist, cover_urls })
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_conn;

    fn song(id: &str) -> SourceTrack {
        SourceTrack {
            source: "youtube".into(),
            source_id: id.into(),
            title: format!("Song {id}"),
            artist: Some("Radiohead".into()),
            album: None,
            duration_ms: Some(200_000),
            artwork_url: Some(format!("https://img/{id}.jpg")),
            thumbnail_url: None,
            artist_refs: Vec::new(),
            source_url: None,
        }
    }

    #[test]
    fn create_add_and_read_back() {
        let conn = test_conn();
        let p = create(&conn, "Workout").unwrap();
        assert_eq!((p.playlist.track_count, p.cover_urls.len()), (0, 0));

        add_track(&conn, p.playlist.id, &song("a")).unwrap();
        let after = add_track(&conn, p.playlist.id, &song("b")).unwrap();
        assert_eq!(after.playlist.track_count, 2);
        assert_eq!(after.cover_urls, ["https://img/a.jpg", "https://img/b.jpg"]);

        let d = detail(&conn, p.playlist.id).unwrap();
        let titles: Vec<_> = d.entries.iter().map(|e| e.track.title.as_str()).collect();
        assert_eq!(titles, ["Song a", "Song b"]);
        assert_eq!(d.entries[0].track.library_added_at, None, "playlists don't fill the library");
    }

    #[test]
    fn the_same_song_twice_is_two_entries() {
        let conn = test_conn();
        let p = create(&conn, "Loop").unwrap().playlist.id;
        add_track(&conn, p, &song("a")).unwrap();
        add_track(&conn, p, &song("a")).unwrap();
        let d = detail(&conn, p).unwrap();
        assert_eq!(d.entries.len(), 2);
        assert_ne!(d.entries[0].entry_id, d.entries[1].entry_id);
        assert_eq!(d.entries[0].track.id, d.entries[1].track.id);
    }

    #[test]
    fn missing_playlists_are_not_found_and_nothing_is_saved() {
        let conn = test_conn();
        assert!(matches!(detail(&conn, 42), Err(DbError::NotFound(_))));
        assert!(matches!(add_track(&conn, 42, &song("a")), Err(DbError::NotFound(_))));
        assert!(tracks::find_by_source(&conn, "youtube", "a").unwrap().is_none(), "rolled back");
    }

    fn import_of(name: &str, songs: &[(&str, Option<&str>)], replace: Option<i64>) -> PlaylistImport {
        PlaylistImport {
            name: name.into(),
            origin_source: "spotify".into(),
            origin_id: "road trip".into(),
            entries: songs
                .iter()
                .map(|(id, origin)| ImportEntry { track: song(id), origin_id: origin.map(String::from) })
                .collect(),
            replace_playlist_id: replace,
            cover_url: None,
            description: None,
        }
    }

    #[test]
    fn an_import_keeps_the_playlists_own_cover_and_description() {
        let conn = test_conn();
        let mut imp = import_of("Road trip", &[("a", Some("a"))], None);
        imp.origin_source = "youtube".into();
        imp.cover_url = Some("https://i.ytimg.com/pl/large.jpg".into());
        imp.description = Some("  Songs for the car  ".into());
        let p = import(&conn, &imp, 1).unwrap();
        assert_eq!(p.playlist.cover_url.as_deref(), Some("https://i.ytimg.com/pl/large.jpg"));
        assert_eq!(p.playlist.description.as_deref(), Some("Songs for the car"));
        let json = serde_json::to_value(&p).unwrap();
        assert_eq!((json["coverUrl"].as_str(), json["description"].as_str()), (Some("https://i.ytimg.com/pl/large.jpg"), Some("Songs for the car")));
        // Updating from a source without them clears them (the playlist then shows its songs' mosaic).
        let mut again = import_of("Road trip", &[("b", Some("b"))], Some(p.playlist.id));
        again.origin_source = "youtube".into();
        let updated = import(&conn, &again, 2).unwrap();
        assert_eq!((updated.playlist.cover_url, updated.playlist.description), (None, None));
    }

    #[test]
    fn an_import_becomes_a_normal_playlist_remembering_its_origin() {
        let conn = test_conn();
        let p = import(&conn, &import_of("Road trip", &[("a", Some("sp1")), ("b", Some("sp2")), ("a", Some("sp3"))], None), 500).unwrap();
        assert_eq!((p.playlist.name.as_str(), p.playlist.track_count), ("Road trip", 3));
        assert_eq!((p.playlist.origin_source.as_deref(), p.playlist.origin_id.as_deref(), p.playlist.imported_at), (Some("spotify"), Some("road trip"), Some(500)));
        let d = detail(&conn, p.playlist.id).unwrap();
        let rows: Vec<_> = d.entries.iter().map(|e| (e.track.source_id.as_str(), e.origin_id.as_deref(), e.position)).collect();
        assert_eq!(rows, [("a", Some("sp1"), 0), ("b", Some("sp2"), 1), ("a", Some("sp3"), 2)], "order and duplicates kept");
        assert_eq!(d.entries[0].track.library_added_at, None, "importing doesn't fill the library");
        // ...and it behaves like any playlist.
        playlists::remove_entry(&conn, d.entries[1].entry_id).unwrap();
        add_track(&conn, p.playlist.id, &song("c")).unwrap();
        assert_eq!(detail(&conn, p.playlist.id).unwrap().entries.len(), 3);
    }

    #[test]
    fn importing_again_can_update_the_same_playlist() {
        let conn = test_conn();
        let first = import(&conn, &import_of("Road trip", &[("a", Some("sp1")), ("b", Some("sp2"))], None), 500).unwrap();
        let previous = previous_import(&conn, "spotify", "road trip").unwrap().expect("found");
        assert_eq!(previous.summary.playlist.id, first.playlist.id);
        let matched: Vec<_> = previous.matches.iter().map(|m| (m.origin_id.as_str(), m.track.source_id.as_str())).collect();
        assert_eq!(matched, [("sp1", "a"), ("sp2", "b")]);

        let updated = import(&conn, &import_of("Road trip 2026", &[("b", Some("sp2")), ("c", Some("sp9"))], Some(first.playlist.id)), 900).unwrap();
        assert_eq!(updated.playlist.id, first.playlist.id, "same playlist, not a copy");
        assert_eq!((updated.playlist.name.as_str(), updated.playlist.imported_at), ("Road trip 2026", Some(900)));
        let ids: Vec<_> = detail(&conn, first.playlist.id).unwrap().entries.into_iter().map(|e| e.track.source_id).collect();
        assert_eq!(ids, ["b", "c"]);
        assert_eq!(playlists::list(&conn).unwrap().len(), 1);
        assert!(previous_import(&conn, "spotify", "something else").unwrap().is_none());
    }

    #[test]
    fn a_failed_import_changes_nothing() {
        let conn = test_conn();
        let mut bad = import_of("Road trip", &[("a", Some("sp1"))], None);
        bad.entries.push(ImportEntry { track: SourceTrack { title: "   ".into(), ..song("b") }, origin_id: None });
        assert!(import(&conn, &bad, 1).is_err(), "a song without a title is refused");
        assert!(playlists::list(&conn).unwrap().is_empty(), "no half-made playlist");
        assert!(tracks::find_by_source(&conn, "youtube", "a").unwrap().is_none(), "no stray songs either");

        let original = import(&conn, &import_of("Keep me", &[("a", Some("sp1"))], None), 1).unwrap();
        let mut bad_update = import_of("Keep me", &[("z", None)], Some(original.playlist.id));
        bad_update.entries[0].track.title = String::new();
        assert!(import(&conn, &bad_update, 2).is_err());
        assert_eq!(detail(&conn, original.playlist.id).unwrap().entries[0].track.source_id, "a", "update rolled back");
        for (name, source, id) in [("x", "", "1"), ("x", "spotify", " ")] {
            let mut no_origin = import_of(name, &[], None);
            no_origin.origin_source = source.into();
            no_origin.origin_id = id.into();
            assert!(import(&conn, &no_origin, 3).is_err());
        }
    }

    #[test]
    fn serializes_flat_for_the_ui() {
        let conn = test_conn();
        let p = create(&conn, "Chill").unwrap().playlist.id;
        add_track(&conn, p, &song("a")).unwrap();
        let json = serde_json::to_value(detail(&conn, p).unwrap()).unwrap();
        assert_eq!(json["name"], "Chill");
        assert_eq!(json["trackCount"], 1);
        assert_eq!(json["coverUrls"][0], "https://img/a.jpg");
        assert_eq!(json["entries"][0]["track"]["sourceId"], "a");
        assert!(json["entries"][0]["entryId"].is_i64());
    }
}
