//! Music metadata (migration 0013): tags (genre, scene, mood, era) and similar artists per
//! artist, release year and tags per song. Written by the app's background enrichment and by
//! your corrections; a lookup replaces what it found before, never your corrections.

use super::{atomic, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Where a tag came from. Corrections ("user") outlive every later lookup.
pub const USER: &str = "user";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub tag: String,
    pub kind: String,
    pub source: String,
    pub weight: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Similar {
    pub key: String,
    pub name: String,
    #[serde(rename = "match")]
    pub strength: f64,
}

/// A lookup's result for one artist, as the app saves it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistLookup {
    pub key: String,
    pub name: String,
    pub mbid: Option<String>,
    pub country: Option<String>,
    pub tags: Vec<Tag>,
    pub similar: Vec<Similar>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistMeta {
    pub key: String,
    pub name: String,
    pub mbid: Option<String>,
    /// Another key for the same artist (same MusicBrainz id), looked up first.
    pub same_as: Option<String>,
    pub country: Option<String>,
    pub fetched_at: Option<i64>,
    pub tags: Vec<Tag>,
    pub similar: Vec<Similar>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackLookup {
    pub key: String,
    pub mbid: Option<String>,
    pub release_year: Option<i64>,
    pub album: Option<String>,
    pub tags: Vec<Tag>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMeta {
    pub key: String,
    pub release_year: Option<i64>,
    pub album: Option<String>,
    pub fetched_at: Option<i64>,
    pub tags: Vec<Tag>,
}

/// When an artist or song was last looked up, and when it may be tried again.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub key: String,
    pub fetched_at: Option<i64>,
    pub retry_at: Option<i64>,
    pub failures: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Artist,
    Track,
}

impl Kind {
    fn table(self) -> (&'static str, &'static str) {
        match self {
            Kind::Artist => ("meta_artists", "artist_key"),
            Kind::Track => ("meta_tracks", "track_key"),
        }
    }
}

fn ensure_artist(conn: &Connection, key: &str, name: &str) -> Result<()> {
    conn.execute("INSERT OR IGNORE INTO meta_artists (artist_key, name) VALUES (?1, ?2)", params![key, name])?;
    Ok(())
}

/// Saves a lookup: its tags and similar artists replace the previous lookup's (not corrections).
pub fn save_artist(conn: &Connection, found: &ArtistLookup, now: i64) -> Result<()> {
    atomic(conn, |conn| {
        ensure_artist(conn, &found.key, &found.name)?;
        // One artist under two spellings: the later one points at the first (same MusicBrainz id).
        let same_as: Option<String> = match &found.mbid {
            Some(mbid) => conn
                .query_row(
                    "SELECT COALESCE(same_as, artist_key) FROM meta_artists WHERE mbid = ?1 AND artist_key <> ?2 ORDER BY rowid LIMIT 1",
                    params![mbid, found.key],
                    |r| r.get(0),
                )
                .optional()?,
            None => None,
        };
        conn.execute(
            "UPDATE meta_artists SET name = ?2, mbid = ?3, same_as = ?4, country = ?5, fetched_at = ?6, retry_at = NULL, failures = 0
             WHERE artist_key = ?1",
            params![found.key, found.name, found.mbid, same_as, found.country, now],
        )?;
        conn.execute("DELETE FROM meta_artist_tags WHERE artist_key = ?1 AND source <> ?2", params![found.key, USER])?;
        let mut insert = conn.prepare(
            "INSERT OR REPLACE INTO meta_artist_tags (artist_key, tag, kind, source, weight) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for t in found.tags.iter().filter(|t| t.source != USER) {
            insert.execute(params![found.key, t.tag, t.kind, t.source, t.weight.clamp(0.0, 1.0)])?;
        }
        conn.execute("DELETE FROM meta_similar WHERE artist_key = ?1", [&found.key])?;
        let mut similar = conn.prepare(
            "INSERT OR REPLACE INTO meta_similar (artist_key, similar_key, similar_name, match) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for s in found.similar.iter().filter(|s| s.key != found.key) {
            similar.execute(params![found.key, s.key, s.name, s.strength.clamp(0.0, 1.0)])?;
        }
        Ok(())
    })
}

pub fn save_track(conn: &Connection, found: &TrackLookup, now: i64) -> Result<()> {
    atomic(conn, |conn| {
        conn.execute(
            "INSERT INTO meta_tracks (track_key, mbid, release_year, album, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (track_key) DO UPDATE SET mbid = ?2, release_year = ?3, album = ?4, fetched_at = ?5, retry_at = NULL, failures = 0",
            params![found.key, found.mbid, found.release_year, found.album, now],
        )?;
        conn.execute("DELETE FROM meta_track_tags WHERE track_key = ?1 AND source <> ?2", params![found.key, USER])?;
        let mut insert =
            conn.prepare("INSERT OR REPLACE INTO meta_track_tags (track_key, tag, kind, source, weight) VALUES (?1, ?2, ?3, ?4, ?5)")?;
        for t in found.tags.iter().filter(|t| t.source != USER) {
            insert.execute(params![found.key, t.tag, t.kind, t.source, t.weight.clamp(0.0, 1.0)])?;
        }
        Ok(())
    })
}

/// A lookup that failed (offline, rate limited): try again from `retry_at`. Earlier results stay.
pub fn mark_failed(conn: &Connection, kind: Kind, key: &str, name: &str, retry_at: i64) -> Result<()> {
    match kind {
        Kind::Artist => ensure_artist(conn, key, name)?,
        Kind::Track => {
            conn.execute("INSERT OR IGNORE INTO meta_tracks (track_key) VALUES (?1)", [key])?;
        }
    }
    let (table, column) = kind.table();
    conn.execute(&format!("UPDATE {table} SET retry_at = ?2, failures = failures + 1 WHERE {column} = ?1"), params![key, retry_at])?;
    Ok(())
}

/// Lookup state of the given artists or songs (ones never looked up are left out).
pub fn status(conn: &Connection, kind: Kind, keys: &[String]) -> Result<Vec<Status>> {
    let (table, column) = kind.table();
    let mut stmt = conn.prepare(&format!("SELECT {column}, fetched_at, retry_at, failures FROM {table} WHERE {column} = ?1"))?;
    let mut out = Vec::new();
    for key in keys {
        if let Some(s) = stmt
            .query_row([key], |r| Ok(Status { key: r.get(0)?, fetched_at: r.get(1)?, retry_at: r.get(2)?, failures: r.get(3)? }))
            .optional()?
        {
            out.push(s);
        }
    }
    Ok(out)
}

/// Your correction: `on` adds the tag to the artist, off removes it (also when a lookup found it).
pub fn set_user_tag(conn: &Connection, key: &str, name: &str, tag: &str, kind: &str, on: bool) -> Result<()> {
    atomic(conn, |conn| {
        ensure_artist(conn, key, name)?;
        conn.execute(
            "INSERT OR REPLACE INTO meta_artist_tags (artist_key, tag, kind, source, weight) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![key, tag, kind, USER, if on { 1.0 } else { 0.0 }],
        )?;
        Ok(())
    })
}

/// Takes a correction back: the tag is as the lookups found it again.
pub fn clear_user_tag(conn: &Connection, key: &str, tag: &str) -> Result<()> {
    conn.execute("DELETE FROM meta_artist_tags WHERE artist_key = ?1 AND tag = ?2 AND source = ?3", params![key, tag, USER])?;
    Ok(())
}

/// Every artist with anything known (looked up, or corrected), with tags and similar artists.
pub fn artists(conn: &Connection) -> Result<Vec<ArtistMeta>> {
    let mut tags: HashMap<String, Vec<Tag>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT artist_key, tag, kind, source, weight FROM meta_artist_tags ORDER BY artist_key, weight DESC")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, Tag { tag: r.get(1)?, kind: r.get(2)?, source: r.get(3)?, weight: r.get(4)? })))? {
        let (key, tag) = row?;
        tags.entry(key).or_default().push(tag);
    }
    let mut similar: HashMap<String, Vec<Similar>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT artist_key, similar_key, similar_name, match FROM meta_similar ORDER BY artist_key, match DESC")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, Similar { key: r.get(1)?, name: r.get(2)?, strength: r.get(3)? })))? {
        let (key, s) = row?;
        similar.entry(key).or_default().push(s);
    }
    let mut stmt = conn.prepare(
        "SELECT artist_key, name, mbid, same_as, country, fetched_at FROM meta_artists
         WHERE fetched_at IS NOT NULL OR artist_key IN (SELECT artist_key FROM meta_artist_tags) ORDER BY artist_key",
    )?;
    let rows = stmt.query_map([], |r| {
        let key: String = r.get(0)?;
        Ok(ArtistMeta {
            tags: tags.remove(&key).unwrap_or_default(),
            similar: similar.remove(&key).unwrap_or_default(),
            key,
            name: r.get(1)?,
            mbid: r.get(2)?,
            same_as: r.get(3)?,
            country: r.get(4)?,
            fetched_at: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// What's known about the given songs (ones never looked up are left out).
pub fn tracks(conn: &Connection, keys: &[String]) -> Result<Vec<TrackMeta>> {
    let mut meta = conn.prepare("SELECT release_year, album, fetched_at FROM meta_tracks WHERE track_key = ?1 AND fetched_at IS NOT NULL")?;
    let mut tag_stmt = conn.prepare("SELECT tag, kind, source, weight FROM meta_track_tags WHERE track_key = ?1 ORDER BY weight DESC")?;
    let mut out = Vec::new();
    for key in keys {
        let Some((release_year, album, fetched_at)) = meta.query_row([key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()? else {
            continue;
        };
        let tags = tag_stmt
            .query_map([key], |r| Ok(Tag { tag: r.get(0)?, kind: r.get(1)?, source: r.get(2)?, weight: r.get(3)? }))?
            .collect::<rusqlite::Result<_>>()?;
        out.push(TrackMeta { key: key.clone(), release_year, album, fetched_at, tags });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_conn;

    fn tag(tag: &str, kind: &str, source: &str, weight: f64) -> Tag {
        Tag { tag: tag.into(), kind: kind.into(), source: source.into(), weight }
    }

    fn lookup(key: &str, mbid: Option<&str>, tags: Vec<Tag>) -> ArtistLookup {
        ArtistLookup {
            key: key.into(),
            name: key.into(),
            mbid: mbid.map(Into::into),
            country: Some("IR".into()),
            tags,
            similar: vec![Similar { key: "yas".into(), name: "Yas".into(), strength: 0.8 }],
        }
    }

    #[test]
    fn a_new_lookup_replaces_the_old_one_but_never_your_corrections() {
        let conn = test_conn();
        save_artist(&conn, &lookup("hichkas", Some("m1"), vec![tag("persian rap", "genre", "lastfm", 1.0), tag("pop", "genre", "lastfm", 0.2)]), 10).unwrap();
        set_user_tag(&conn, "hichkas", "Hichkas", "dark", "mood", true).unwrap();
        set_user_tag(&conn, "hichkas", "Hichkas", "pop", "genre", false).unwrap();
        save_artist(&conn, &lookup("hichkas", Some("m1"), vec![tag("persian rap", "genre", "lastfm", 0.9), tag("pop", "genre", "lastfm", 0.3)]), 20).unwrap();

        let all = artists(&conn).unwrap();
        assert_eq!(all.len(), 1);
        let a = &all[0];
        assert_eq!((a.fetched_at, a.country.as_deref(), a.mbid.as_deref()), (Some(20), Some("IR"), Some("m1")));
        let has = |t: &str, s: &str, w: f64| a.tags.iter().any(|x| x.tag == t && x.source == s && (x.weight - w).abs() < 1e-9);
        assert!(has("persian rap", "lastfm", 0.9));
        assert!(has("dark", "user", 1.0), "your tag stays");
        assert!(has("pop", "user", 0.0), "your removal stays");
        assert!(has("pop", "lastfm", 0.3), "the lookup's own answer is kept beside it (the app applies the removal)");
        assert_eq!(a.similar, vec![Similar { key: "yas".into(), name: "Yas".into(), strength: 0.8 }]);

        clear_user_tag(&conn, "hichkas", "pop").unwrap();
        assert!(!artists(&conn).unwrap()[0].tags.iter().any(|t| t.source == USER && t.tag == "pop"));
    }

    #[test]
    fn one_artist_under_two_spellings_is_linked_not_duplicated() {
        let conn = test_conn();
        save_artist(&conn, &lookup("hichkas", Some("m1"), vec![]), 10).unwrap();
        save_artist(&conn, &lookup("هیچکس", Some("m1"), vec![]), 11).unwrap();
        save_artist(&conn, &lookup("yas", Some("m2"), vec![]), 12).unwrap();
        let all = artists(&conn).unwrap();
        let same_as = |k: &str| all.iter().find(|a| a.key == k).unwrap().same_as.clone();
        assert_eq!(same_as("هیچکس").as_deref(), Some("hichkas"));
        assert_eq!(same_as("hichkas"), None);
        assert_eq!(same_as("yas"), None);
    }

    #[test]
    fn failures_wait_and_count_and_keep_what_was_known() {
        let conn = test_conn();
        let keys = vec!["hichkas".to_string(), "never".to_string()];
        assert!(status(&conn, Kind::Artist, &keys).unwrap().is_empty());
        save_artist(&conn, &lookup("hichkas", None, vec![tag("persian rap", "genre", "lastfm", 1.0)]), 10).unwrap();
        mark_failed(&conn, Kind::Artist, "hichkas", "Hichkas", 500).unwrap();
        mark_failed(&conn, Kind::Artist, "hichkas", "Hichkas", 900).unwrap();
        let s = status(&conn, Kind::Artist, &keys).unwrap();
        assert_eq!(s, vec![Status { key: "hichkas".into(), fetched_at: Some(10), retry_at: Some(900), failures: 2 }]);
        assert_eq!(artists(&conn).unwrap()[0].tags.len(), 1, "a failed refresh keeps the earlier tags");
        save_artist(&conn, &lookup("hichkas", None, vec![]), 1000).unwrap();
        assert_eq!(status(&conn, Kind::Artist, &keys).unwrap()[0].failures, 0, "a success starts the count again");
    }

    #[test]
    fn songs_keep_year_album_and_tags() {
        let conn = test_conn();
        let found = TrackLookup {
            key: "youtube:abc".into(),
            mbid: Some("r1".into()),
            release_year: Some(1994),
            album: Some("Dummy".into()),
            tags: vec![tag("melancholic", "mood", "lastfm", 1.0)],
        };
        save_track(&conn, &found, 5).unwrap();
        mark_failed(&conn, Kind::Track, "youtube:never", "", 50).unwrap();
        let got = tracks(&conn, &["youtube:abc".to_string(), "youtube:never".to_string()]).unwrap();
        assert_eq!(got.len(), 1, "a song only tried, never found, has nothing to show");
        assert_eq!((got[0].release_year, got[0].album.as_deref(), got[0].tags.len()), (Some(1994), Some("Dummy"), 1));
        assert_eq!(status(&conn, Kind::Track, &["youtube:never".to_string()]).unwrap()[0].retry_at, Some(50));
    }

    #[test]
    fn weights_are_kept_within_zero_to_one_and_an_artist_is_not_similar_to_itself() {
        let conn = test_conn();
        let mut found = lookup("a", None, vec![tag("x", "genre", "lastfm", 7.0)]);
        found.similar.push(Similar { key: "a".into(), name: "A".into(), strength: 1.0 });
        save_artist(&conn, &found, 1).unwrap();
        let a = &artists(&conn).unwrap()[0];
        assert_eq!(a.tags[0].weight, 1.0);
        assert!(a.similar.iter().all(|s| s.key != "a"));
    }
}
