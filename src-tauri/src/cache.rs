//! The audio cache: one folder of downloaded songs, kept under a size limit.
//!
//! Files are named after the song, ending with its identity in brackets:
//!
//!   `Karma Police - Radiohead [youtube-nbCOAPR33ME].webm`
//!
//! (with `.part` appended while downloading). The bracketed `<source>-<id>` key
//! keeps names unique (songs can share a title) and lets the app recognise its
//! own files. Older files named just `youtube-<id>.webm` are recognised too and
//! renamed. The folder is the truth; the `cache` table indexes it and remembers
//! when each song was last played, which decides what to remove first when the
//! cache is over its limit.
//!
//! Safety: everything here only ever touches files whose names end in
//! `[<known source>-<id>].<ext>` (or the old `<source>-<id>.<ext>`), so other
//! files in the folder can't be harmed.

use crate::db::models::CacheEntry;
use crate::db::{self, cache as index, playlists, tracks};
use crate::settings;
use std::collections::HashSet;
use rusqlite::Connection;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{PoisonError, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// A chosen location gets its own subfolder, so the cache never mixes with the user's files.
pub const SUBFOLDER: &str = "Tunewell cache";
/// Partial downloads untouched this long are abandoned and removed.
const STALE_PARTIAL: Duration = Duration::from_secs(24 * 60 * 60);

/// A file in the cache folder, recognised by its name.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CacheFile {
    source: String,
    source_id: String,
    partial: bool,
    /// Extension of the finished file (e.g. "webm").
    ext: String,
    /// Named the old way (`youtube-<id>.webm`), before songs got readable names.
    legacy: bool,
}

impl CacheFile {
    fn key(&self) -> String {
        format!("{}-{}", self.source, self.source_id)
    }
}

/// Recognises cache files: `<title> [<source>-<id>].<ext>` or the old `<source>-<id>.<ext>`,
/// optionally with `.part` / `.ytdl` while downloading. `sources`: the known source names.
fn parse_name(name: &str, sources: &[String]) -> Option<CacheFile> {
    let (name, partial) = match name.strip_suffix(".part").or_else(|| name.strip_suffix(".ytdl")) {
        Some(rest) => (rest, true),
        None => (name, false),
    };
    let (stem, ext) = name.rsplit_once('.')?;
    if !((1..=5).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric())) {
        return None;
    }
    let (key, legacy) = match stem.strip_suffix(']').and_then(|s| s.rsplit_once(" [")) {
        Some((_title, key)) => (key, false),
        None => (stem, true),
    };
    let (source, source_id) = key.split_once('-')?;
    let valid_id = (1..=64).contains(&source_id.len())
        && source_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    (valid_id && sources.iter().any(|s| s == source)).then(|| CacheFile {
        source: source.to_string(),
        source_id: source_id.to_string(),
        partial,
        ext: ext.to_string(),
        legacy,
    })
}

/// Longest title/artist part of a file name (Windows paths are limited to 260 characters).
const MAX_NAME_CHARS: usize = 120;

/// The file name stem for a song: `<Title> - <Artist> [<source>-<id>]`, safe on Windows.
pub fn file_stem(title: &str, artist: Option<&str>, source: &str, source_id: &str) -> String {
    let title = clean_name_part(title);
    let title = if title.is_empty() { "Unknown title".to_string() } else { title };
    let readable = match artist.map(clean_name_part).filter(|a| !a.is_empty()) {
        Some(artist) => format!("{title} - {artist}"),
        None => title,
    };
    let readable: String = readable.chars().take(MAX_NAME_CHARS).collect();
    format!("{} [{source}-{source_id}]", readable.trim_end_matches([' ', '.', '-']))
}

/// Replaces characters Windows doesn't allow in file names, collapses whitespace,
/// and drops trailing dots/spaces (which Windows strips silently).
fn clean_name_part(text: &str) -> String {
    let replaced: String = text
        .chars()
        .map(|c| match c {
            '/' | '\\' | '|' | ':' => '-',
            '"' => '\'',
            '<' | '>' | '?' | '*' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.trim_matches(|c: char| c == '.' || c == ' ').to_string()
}

/// How full the cache is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheUsage {
    /// Finished songs plus downloads in progress.
    pub used_bytes: u64,
    pub file_count: u64,
    /// Part of `used_bytes` that is downloads in progress.
    pub partial_bytes: u64,
    /// Cached songs kept because they're in playlists in use.
    pub protected_count: u64,
    pub protected_bytes: u64,
}

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// What the cache keeps, and for how long.
#[derive(Debug, Clone, Default)]
pub struct CachePolicy {
    pub max_bytes: u64,
    /// Songs not played for this long are removed (None: never).
    pub expire_after_ms: Option<i64>,
    /// Songs in playlists in use: never expired, and removed for space only as a last resort.
    pub protected: HashSet<i64>,
}

impl CachePolicy {
    /// The policy from the user's settings, as of `now`.
    pub fn from_settings(conn: &Connection, now: i64) -> db::Result<Self> {
        let expire_days = settings::cache_expire_days(conn)?;
        let mut protected = playlists::tracks_in_playlists_used_since(conn, now - settings::PLAYLIST_IN_USE_DAYS * DAY_MS)?;
        // Favorites work like a playlist that's always in use.
        protected.extend(db::favorites::track_ids(conn)?);
        // So do playlists kept for offline listening.
        protected.extend(crate::offline::kept_track_ids(conn)?);
        Ok(Self {
            max_bytes: settings::cache_max_bytes(conn)? as u64,
            expire_after_ms: (expire_days > 0).then_some(expire_days * DAY_MS),
            protected,
        })
    }
}

/// A finished file that could be evicted.
struct Evictable {
    path: PathBuf,
    size: u64,
    /// Indexed track, or None for a file whose song isn't in the database.
    track_id: Option<i64>,
    /// Last played (indexed) or file time (unindexed): older goes first.
    last_used: i64,
    /// `<source>-<id>`.
    key: String,
    /// In a playlist in use.
    protected: bool,
}

pub struct CacheManager {
    /// The folder songs are kept in.
    dir: RwLock<PathBuf>,
    /// Where the cache lives when no location has been chosen.
    default_dir: PathBuf,
    /// Names of the music sources whose files this cache may hold (e.g. "youtube").
    sources: Vec<String>,
}

impl CacheManager {
    /// `chosen` is a user-picked location (the cache lives in its SUBFOLDER), or None for the default.
    pub fn new(default_dir: PathBuf, chosen: Option<PathBuf>, sources: Vec<String>) -> Self {
        let dir = chosen.map(|c| c.join(SUBFOLDER)).unwrap_or_else(|| default_dir.clone());
        Self { dir: RwLock::new(dir), default_dir, sources }
    }

    pub fn dir(&self) -> PathBuf {
        self.dir.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub fn is_default(&self) -> bool {
        self.dir() == self.default_dir
    }

    /// Reconciles the index with the folder and returns how full it is:
    /// finished files are indexed, missing ones forgotten, empty and stale partial files removed.
    /// `protected`: songs to count as protected in the usage.
    pub fn sync(&self, conn: &Connection, protected: &HashSet<i64>, now: i64) -> db::Result<CacheUsage> {
        Ok(self.scan(conn, protected, now)?.0)
    }

    /// Sync, then apply the policy:
    ///  1. remove songs not played within the expiry period (unless protected);
    ///  2. while over the size limit, remove unprotected songs (least recently played
    ///     first, songs no longer in the database before any), then protected ones.
    /// `keep` (a `<source>-<id>` key, e.g. the song about to play) is never removed.
    pub fn maintain(&self, conn: &Connection, policy: &CachePolicy, keep: Option<&str>, now: i64) -> db::Result<CacheUsage> {
        let (mut usage, candidates) = self.scan(conn, &policy.protected, now)?;
        let mut remaining = Vec::with_capacity(candidates.len());
        for c in candidates {
            let expired = policy.expire_after_ms.is_some_and(|age| now - c.last_used > age);
            if expired && !c.protected && keep != Some(c.key.as_str()) && self.evict(conn, &c, &mut usage)? {
                continue;
            }
            remaining.push(c);
        }

        remaining.sort_by_key(|c| (c.protected, c.track_id.is_some(), c.last_used));
        for victim in remaining {
            if usage.used_bytes <= policy.max_bytes {
                break;
            }
            if keep != Some(victim.key.as_str()) {
                self.evict(conn, &victim, &mut usage)?;
            }
        }
        Ok(usage)
    }

    /// Deletes one cached song; false if the file couldn't be deleted (e.g. in use).
    fn evict(&self, conn: &Connection, victim: &Evictable, usage: &mut CacheUsage) -> db::Result<bool> {
        if std::fs::remove_file(&victim.path).is_err() {
            return Ok(false);
        }
        if let Some(id) = victim.track_id {
            index::remove(conn, id)?;
        }
        usage.used_bytes -= victim.size;
        usage.file_count -= 1;
        if victim.protected {
            usage.protected_count -= 1;
            usage.protected_bytes -= victim.size;
        }
        Ok(true)
    }

    /// The cached file for a track, if it's really there. A missing file is forgotten.
    pub fn get(&self, conn: &Connection, track_id: i64) -> db::Result<Option<CacheEntry>> {
        let Some(entry) = index::get(conn, track_id)? else { return Ok(None) };
        let ok = std::fs::metadata(&entry.file_path).map(|m| m.is_file() && m.len() > 0).unwrap_or(false);
        if ok {
            Ok(Some(entry))
        } else {
            index::remove(conn, track_id)?;
            Ok(None)
        }
    }

    pub fn exists(&self, conn: &Connection, track_id: i64) -> db::Result<bool> {
        Ok(self.get(conn, track_id)?.is_some())
    }

    /// Records that a song was played from the cache (keeps it from being evicted soon).
    pub fn touch(&self, conn: &Connection, source: &str, source_id: &str, now: i64) -> db::Result<()> {
        if let Some(track) = tracks::find_by_source(conn, source, source_id)? {
            index::touch(conn, track.id, now)?;
        }
        Ok(())
    }

    /// Deletes a song's files (finished or partial) and its index row, e.g. when the file is damaged.
    /// Returns whether anything was removed.
    pub fn remove(&self, conn: &Connection, source: &str, source_id: &str) -> db::Result<bool> {
        let mut removed = false;
        for (path, file) in self.owned_files() {
            if file.source == source && file.source_id == source_id && std::fs::remove_file(&path).is_ok() {
                removed = true;
            }
        }
        if let Some(track) = tracks::find_by_source(conn, source, source_id)? {
            removed |= index::remove(conn, track.id)?.is_some();
        }
        Ok(removed)
    }

    /// Deletes these songs' files (`(source, source_id)`), scanning the folder once.
    /// Returns how many songs had files, and the bytes freed.
    pub fn remove_many(&self, conn: &Connection, songs: &HashSet<(String, String)>) -> db::Result<(u64, u64)> {
        let (mut removed, mut freed) = (HashSet::new(), 0);
        for (path, file) in self.owned_files() {
            let key = (file.source.clone(), file.source_id.clone());
            if !songs.contains(&key) {
                continue;
            }
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(&path).is_ok() {
                freed += size;
                removed.insert(key);
            }
        }
        for (source, source_id) in songs {
            if let Some(track) = tracks::find_by_source(conn, source, source_id)? {
                index::remove(conn, track.id)?;
            }
        }
        Ok((removed.len() as u64, freed))
    }

    /// Deletes every cached song (only files the cache owns). Returns the bytes freed.
    pub fn clear(&self, conn: &Connection) -> db::Result<u64> {
        let mut freed = 0;
        for (path, _) in self.owned_files() {
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(&path).is_ok() {
                freed += size;
            }
        }
        conn.execute("DELETE FROM cache", [])?;
        Ok(freed)
    }

    /// Moves the cache to `chosen` (its SUBFOLDER), or back to the default with None.
    /// The old cache is cleared rather than moved: it can be downloaded again.
    pub fn set_location(&self, conn: &Connection, chosen: Option<&Path>) -> Result<(), String> {
        let new_dir = match chosen {
            Some(parent) => {
                if !parent.is_absolute() {
                    return Err("Choose a full folder path.".into());
                }
                parent.join(SUBFOLDER)
            }
            None => self.default_dir.clone(),
        };
        if new_dir == self.dir() {
            return Ok(());
        }
        std::fs::create_dir_all(&new_dir).map_err(|e| format!("Can't use that folder: {e}"))?;
        let probe = new_dir.join(".tunewell-write-test");
        std::fs::write(&probe, b"ok").map_err(|e| format!("Can't write to that folder: {e}"))?;
        let _ = std::fs::remove_file(&probe);

        self.clear(conn).map_err(|e| e.to_string())?;
        *self.dir.write().unwrap_or_else(PoisonError::into_inner) = new_dir;
        Ok(())
    }

    /// Renames a finished file to `<Title> - <Artist> [key].<ext>` if it isn't already.
    /// Returns the path to use (the old one if renaming isn't possible, e.g. the file is in use).
    fn rename_to_title(&self, path: &Path, file: &CacheFile, title: &str, artist: Option<&str>) -> PathBuf {
        let wanted = path.with_file_name(format!("{}.{}", file_stem(title, artist, &file.source, &file.source_id), file.ext));
        if wanted == path || wanted.exists() {
            return path.to_path_buf();
        }
        match std::fs::rename(path, &wanted) {
            Ok(()) => wanted,
            Err(_) => path.to_path_buf(),
        }
    }

    /// The songs fully downloaded in the folder, as `<source>-<id>` keys (what the UI
    /// marks as available offline). Reads the folder, so it's right even before indexing.
    pub fn downloaded_keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = self
            .owned_files()
            .into_iter()
            .filter(|(path, file)| !file.partial && std::fs::metadata(path).is_ok_and(|m| m.len() > 0))
            .map(|(_, file)| file.key())
            .collect();
        keys.sort();
        keys.dedup();
        keys
    }

    /// Files in the folder that the cache owns, with their parsed names.
    fn owned_files(&self) -> Vec<(PathBuf, CacheFile)> {
        let Ok(entries) = std::fs::read_dir(self.dir()) else { return Vec::new() };
        entries
            .filter_map(Result::ok)
            .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
            .filter_map(|e| {
                let file = parse_name(e.file_name().to_str()?, &self.sources)?;
                Some((e.path(), file))
            })
            .collect()
    }

    fn scan(&self, conn: &Connection, protected: &HashSet<i64>, now: i64) -> db::Result<(CacheUsage, Vec<Evictable>)> {
        let dir = self.dir();
        let _ = std::fs::create_dir_all(&dir);
        let mut usage = CacheUsage::default();
        let mut candidates = Vec::new();
        let mut seen_paths = Vec::new();

        for (path, file) in self.owned_files() {
            let Ok(meta) = std::fs::metadata(&path) else { continue };
            let modified = meta.modified().ok().map(to_ms).unwrap_or(now);
            if file.partial {
                if now - modified > STALE_PARTIAL.as_millis() as i64 {
                    let _ = std::fs::remove_file(&path);
                } else {
                    usage.used_bytes += meta.len();
                    usage.partial_bytes += meta.len();
                }
                continue;
            }
            if meta.len() == 0 {
                let _ = std::fs::remove_file(&path); // a failed write; never playable
                continue;
            }

            let track = tracks::find_by_source(conn, &file.source, &file.source_id)?;
            // Keep the name in step with the song (renames old-style names and changed titles).
            let path = match &track {
                Some(t) => self.rename_to_title(&path, &file, &t.title, t.artist_name.as_deref()),
                None => path,
            };
            let path_str = path.to_string_lossy().into_owned();
            let last_used = match &track {
                Some(t) => {
                    let existing = index::get(conn, t.id)?;
                    let entry = CacheEntry {
                        track_id: t.id,
                        file_path: path_str.clone(),
                        size_bytes: meta.len() as i64,
                        format: path.extension().and_then(|e| e.to_str()).map(String::from),
                        created_at: existing.as_ref().map_or(modified, |e| e.created_at),
                        last_accessed_at: existing.as_ref().map_or(modified, |e| e.last_accessed_at),
                    };
                    if existing.as_ref() != Some(&entry) {
                        index::put(conn, &entry)?;
                    }
                    entry.last_accessed_at
                }
                None => modified,
            };
            let is_protected = track.as_ref().is_some_and(|t| protected.contains(&t.id));
            usage.used_bytes += meta.len();
            usage.file_count += 1;
            if is_protected {
                usage.protected_count += 1;
                usage.protected_bytes += meta.len();
            }
            seen_paths.push(path_str);
            candidates.push(Evictable {
                path,
                size: meta.len(),
                track_id: track.map(|t| t.id),
                last_used,
                key: file.key(),
                protected: is_protected,
            });
        }

        // Forget index rows whose files are gone (deleted outside the app, or an old location).
        let mut stmt = conn.prepare("SELECT track_id, file_path FROM cache")?;
        let rows: Vec<(i64, String)> =
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for (track_id, file_path) in rows {
            if !seen_paths.contains(&file_path) {
                index::remove(conn, track_id)?;
            }
        }
        Ok((usage, candidates))
    }
}

fn to_ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::NewTrack;
    use crate::db::test_conn;
    use std::fs;

    const DAY: i64 = 24 * 60 * 60 * 1000;

    struct Fixture {
        conn: Connection,
        cache: CacheManager,
        dir: PathBuf,
    }

    fn fixture(name: &str) -> Fixture {
        let dir = std::env::temp_dir().join(format!("tunewell-cache-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Fixture { conn: test_conn(), cache: CacheManager::new(dir.clone(), None, vec!["youtube".into()]), dir }
    }

    impl Fixture {
        /// A song in the database (title = its id), with a cached file of `size` bytes last played at `played`.
        fn song(&self, id: &str, size: usize, played: i64) -> i64 {
            let t = tracks::upsert_track(
                &self.conn,
                &NewTrack { source: "youtube".into(), source_id: id.into(), title: id.into(), ..Default::default() },
            )
            .unwrap();
            fs::write(self.dir.join(format!("{id} [youtube-{id}].webm")), vec![0u8; size]).unwrap();
            self.cache.sync(&self.conn, &HashSet::new(), played).unwrap();
            index::touch(&self.conn, t.id, played).unwrap();
            t.id
        }
        fn files(&self) -> Vec<String> {
            let mut names: Vec<_> =
                fs::read_dir(&self.dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        }
        fn age(&self, name: &str, ms_ago: i64, now: i64) {
            let when = UNIX_EPOCH + Duration::from_millis((now - ms_ago) as u64);
            fs::File::options().write(true).open(self.dir.join(name)).unwrap().set_modified(when).unwrap();
        }
    }

    fn now() -> i64 {
        to_ms(SystemTime::now())
    }

    fn size_only(max_bytes: u64) -> CachePolicy {
        CachePolicy { max_bytes, ..Default::default() }
    }

    const BIG: u64 = u64::MAX;

    #[test]
    fn several_songs_go_in_one_pass_and_their_index_rows_too() {
        let fx = fixture("remove-many");
        let now = now();
        let (a, _b) = (fx.song("a", 100, now), fx.song("b", 200, now));
        let c = fx.song("c", 300, now);
        let songs = [("youtube", "a"), ("youtube", "c"), ("youtube", "not-cached")]
            .iter()
            .map(|(s, i)| (s.to_string(), i.to_string()))
            .collect();
        assert_eq!(fx.cache.remove_many(&fx.conn, &songs).unwrap(), (2, 400));
        assert_eq!(fx.files(), vec!["b [youtube-b].webm"]);
        assert!(fx.cache.get(&fx.conn, a).unwrap().is_none());
        assert!(fx.cache.get(&fx.conn, c).unwrap().is_none());
    }

    #[test]
    fn songs_of_playlists_kept_offline_are_protected_however_old() {
        let fx = fixture("kept-offline");
        let now = now();
        let kept = fx.song("kept", 100, now);
        let list = db::playlists::create(&fx.conn, "Road trip").unwrap().id;
        db::playlists::add_track(&fx.conn, list, kept).unwrap();
        // Old enough not to count as "in use" any more.
        fx.conn.execute("UPDATE playlists SET updated_at = 0", []).unwrap();
        assert!(!CachePolicy::from_settings(&fx.conn, now).unwrap().protected.contains(&kept));
        crate::offline::set_kept(&fx.conn, Some(list), true).unwrap();
        assert!(CachePolicy::from_settings(&fx.conn, now).unwrap().protected.contains(&kept));
    }

    #[test]
    fn favorites_are_kept_like_songs_of_a_playlist_in_use() {
        let fx = fixture("favorites");
        let now = now();
        let liked = fx.song("liked", 100, now - 200 * DAY);
        fx.song("stale", 100, now - 200 * DAY);
        db::favorites::add(&fx.conn, liked).unwrap();
        let policy = CachePolicy::from_settings(&fx.conn, now).unwrap();
        assert!(policy.protected.contains(&liked));
        fx.cache.maintain(&fx.conn, &CachePolicy { expire_after_ms: Some(30 * DAY), ..policy }, None, now).unwrap();
        assert_eq!(fx.files(), vec!["liked [youtube-liked].webm"], "the favorite survives expiry");
    }

    #[test]
    fn downloaded_keys_are_the_finished_songs_only() {
        let fx = fixture("downloaded");
        for name in [
            "Creep - Radiohead [youtube-aaa].webm",
            "Old style youtube-bbb.webm", // not ours: no key
            "youtube-ccc.m4a",            // the old naming
            "Half [youtube-ddd].webm.part",
            "Empty [youtube-eee].webm",
            "notes.txt",
        ] {
            let size = if name.starts_with("Empty") { 0 } else { 10 };
            fs::write(fx.dir.join(name), vec![0u8; size]).unwrap();
        }
        assert_eq!(fx.cache.downloaded_keys(), vec!["youtube-aaa", "youtube-ccc"]);
    }

    #[test]
    fn songs_not_played_for_a_while_are_removed_even_with_room_to_spare() {
        let fx = fixture("expire");
        let now = now();
        fx.song("fresh", 100, now - 2 * DAY);
        fx.song("stale", 100, now - 40 * DAY);
        let policy = CachePolicy { max_bytes: BIG, expire_after_ms: Some(30 * DAY), ..Default::default() };
        let usage = fx.cache.maintain(&fx.conn, &policy, None, now).unwrap();
        assert_eq!(fx.files(), ["fresh [youtube-fresh].webm"]);
        assert_eq!((usage.used_bytes, usage.file_count), (100, 1));
    }

    #[test]
    fn songs_in_playlists_in_use_are_never_expired() {
        let fx = fixture("protect-expire");
        let now = now();
        let old_but_listed = fx.song("listed", 100, now - 200 * DAY);
        fx.song("stale", 100, now - 200 * DAY);
        let policy = CachePolicy {
            max_bytes: BIG,
            expire_after_ms: Some(30 * DAY),
            protected: [old_but_listed].into_iter().collect(),
        };
        let usage = fx.cache.maintain(&fx.conn, &policy, None, now).unwrap();
        assert_eq!(fx.files(), ["listed [youtube-listed].webm"]);
        assert_eq!((usage.protected_count, usage.protected_bytes), (1, 100));
    }

    #[test]
    fn never_expiring_keeps_old_songs() {
        let fx = fixture("never");
        fx.song("ancient", 100, now() - 1000 * DAY);
        fx.cache.maintain(&fx.conn, &size_only(BIG), None, now()).unwrap();
        assert_eq!(fx.files(), ["ancient [youtube-ancient].webm"]);
    }

    #[test]
    fn the_song_about_to_play_is_never_expired() {
        let fx = fixture("keep-expire");
        fx.song("old", 100, now() - 100 * DAY);
        let policy = CachePolicy { max_bytes: BIG, expire_after_ms: Some(DAY), ..Default::default() };
        fx.cache.maintain(&fx.conn, &policy, Some("youtube-old"), now()).unwrap();
        assert_eq!(fx.files(), ["old [youtube-old].webm"]);
    }

    #[test]
    fn songs_not_in_the_database_expire_by_file_age() {
        let fx = fixture("orphan-expire");
        let now = now();
        fs::write(fx.dir.join("youtube-orphan.webm"), b"x").unwrap();
        fx.age("youtube-orphan.webm", 60 * DAY, now);
        let policy = CachePolicy { max_bytes: BIG, expire_after_ms: Some(30 * DAY), ..Default::default() };
        fx.cache.maintain(&fx.conn, &policy, None, now).unwrap();
        assert!(fx.files().is_empty());
    }

    #[test]
    fn for_space_unprotected_songs_go_first_even_if_played_more_recently() {
        let fx = fixture("protect-size");
        let now = now();
        let listed = fx.song("listed", 400, now - 10 * DAY); // older, but in a playlist in use
        fx.song("recent", 400, now - DAY);
        let policy = CachePolicy { max_bytes: 500, protected: [listed].into_iter().collect(), ..Default::default() };
        fx.cache.maintain(&fx.conn, &policy, None, now).unwrap();
        assert_eq!(fx.files(), ["listed [youtube-listed].webm"]);
    }

    #[test]
    fn protected_songs_go_only_when_nothing_else_is_left() {
        let fx = fixture("protect-last");
        let now = now();
        let a = fx.song("a", 400, now - 3 * DAY);
        let b = fx.song("b", 400, now - DAY);
        let policy = CachePolicy { max_bytes: 500, protected: [a, b].into_iter().collect(), ..Default::default() };
        let usage = fx.cache.maintain(&fx.conn, &policy, None, now).unwrap();
        assert_eq!(fx.files(), ["b [youtube-b].webm"], "least recently played protected song goes");
        assert_eq!((usage.used_bytes, usage.protected_count), (400, 1));
    }

    #[test]
    fn policy_from_settings_protects_songs_of_playlists_in_use() {
        let fx = fixture("policy");
        let now = now();
        let listed = fx.song("listed", 10, now);
        fx.song("loose", 10, now);
        let p = playlists::create(&fx.conn, "Gym").unwrap();
        playlists::add_track(&fx.conn, p.id, listed).unwrap();
        let policy = CachePolicy::from_settings(&fx.conn, now).unwrap();
        assert_eq!(policy.protected, [listed].into_iter().collect());
        assert_eq!(policy.expire_after_ms, Some(30 * DAY));
        assert_eq!(policy.max_bytes, settings::DEFAULT_CACHE_MAX_BYTES as u64);

        // A playlist untouched for longer than the in-use window no longer protects.
        let long_ago = now - (settings::PLAYLIST_IN_USE_DAYS + 1) * DAY;
        fx.conn.execute("UPDATE playlists SET updated_at = ?1, last_played_at = ?1", [long_ago]).unwrap();
        assert!(CachePolicy::from_settings(&fx.conn, now).unwrap().protected.is_empty());
    }

    fn yt() -> Vec<String> {
        vec!["youtube".into()]
    }

    #[test]
    fn recognises_new_and_old_style_names() {
        let f = |s: &str| parse_name(s, &yt());
        let new = f("Karma Police - Radiohead [youtube-nbCOAPR33ME].webm").unwrap();
        assert_eq!((new.source.as_str(), new.source_id.as_str(), new.ext.as_str()), ("youtube", "nbCOAPR33ME", "webm"));
        assert!(!new.legacy && !new.partial);
        assert!(f("Song [Live] - Band [youtube-AbC_12-x].m4a").is_some(), "brackets in the title are fine");
        assert!(f("Karma Police - Radiohead [youtube-nbCOAPR33ME].webm.part").unwrap().partial);
        let old = f("youtube-AbC_12-xyz.webm").unwrap();
        assert!(old.legacy);
        assert_eq!(old.source_id, "AbC_12-xyz");
        assert!(f("youtube-abc.m4a.ytdl").unwrap().partial);
    }

    #[test]
    fn never_recognises_other_files() {
        for not_ours in [
            "notes.txt",
            "holiday.webm",
            "Song [Live].mp3",
            "Concert [live-2019].webm", // looks like a key, but "live" isn't a music source
            "YouTube-abc.webm",
            "youtube-.webm",
            "Song [youtube-].webm",
            "youtube-abc",
            "youtube-a b.webm",
            ".yt-dlp-cache",
            "youtube-abc.toolongext",
            "desktop.ini",
        ] {
            assert_eq!(parse_name(not_ours, &yt()), None, "{not_ours}");
        }
    }

    #[test]
    fn file_names_are_readable_and_safe_on_windows() {
        assert_eq!(file_stem("Karma Police", Some("Radiohead"), "youtube", "nbCOAPR33ME"), "Karma Police - Radiohead [youtube-nbCOAPR33ME]");
        assert_eq!(file_stem("Sparks", None, "youtube", "x"), "Sparks [youtube-x]");
        assert_eq!(file_stem("  ", Some(""), "youtube", "x"), "Unknown title [youtube-x]");
        assert_eq!(
            file_stem("What? A/B: \"Live\" <Remix>*", Some("AC/DC|Band"), "youtube", "x"),
            "What A-B- 'Live' Remix - AC-DC-Band [youtube-x]"
        );
        assert_eq!(file_stem("Ending dots...", None, "youtube", "x"), "Ending dots [youtube-x]");
        assert_eq!(file_stem("گل گندم", Some("شجریان"), "youtube", "x"), "گل گندم - شجریان [youtube-x]", "any script is kept");
        let long = file_stem(&"a".repeat(500), Some("b"), "youtube", "nbCOAPR33ME");
        assert!(long.chars().count() <= MAX_NAME_CHARS + " [youtube-nbCOAPR33ME]".len());
        assert!(parse_name(&format!("{long}.webm"), &yt()).is_some(), "names we make are names we recognise");
    }

    #[test]
    fn renames_old_style_files_and_changed_titles() {
        let fx = fixture("rename");
        let t = tracks::upsert_track(
            &fx.conn,
            &NewTrack { source: "youtube".into(), source_id: "abc".into(), title: "Old Title".into(), artist: Some("Band".into()), ..Default::default() },
        )
        .unwrap();
        fs::write(fx.dir.join("youtube-abc.webm"), b"audio").unwrap();
        fx.cache.sync(&fx.conn, &HashSet::new(), now()).unwrap();
        assert_eq!(fx.files(), ["Old Title - Band [youtube-abc].webm"]);
        assert!(index::get(&fx.conn, t.id).unwrap().unwrap().file_path.ends_with("Old Title - Band [youtube-abc].webm"));

        tracks::upsert_track(
            &fx.conn,
            &NewTrack { source: "youtube".into(), source_id: "abc".into(), title: "New Title".into(), ..Default::default() },
        )
        .unwrap();
        fx.cache.sync(&fx.conn, &HashSet::new(), now()).unwrap();
        assert_eq!(fx.files(), ["New Title - Band [youtube-abc].webm"]);

        // Files whose song isn't in the database keep their names.
        fs::write(fx.dir.join("youtube-zzz.webm"), b"audio").unwrap();
        fx.cache.sync(&fx.conn, &HashSet::new(), now()).unwrap();
        assert!(fx.files().contains(&"youtube-zzz.webm".to_string()));
    }

    #[test]
    fn sync_indexes_counts_and_tidies() {
        let fx = fixture("sync");
        let now = now();
        let id = fx.song("aaa", 1000, now);
        fs::write(fx.dir.join("youtube-orphan.webm"), vec![0u8; 500]).unwrap(); // song not in the database
        fs::write(fx.dir.join("youtube-fresh.webm.part"), vec![0u8; 300]).unwrap(); // downloading now
        fs::write(fx.dir.join("youtube-old.webm.part"), vec![0u8; 300]).unwrap();
        fx.age("youtube-old.webm.part", 2 * DAY, now); // abandoned
        fs::write(fx.dir.join("youtube-empty.webm"), b"").unwrap(); // failed write
        fs::write(fx.dir.join("notes.txt"), b"mine").unwrap(); // not ours
        fs::write(fx.dir.join("Song [Live].mp3"), b"mine").unwrap(); // not ours either

        let usage = fx.cache.sync(&fx.conn, &HashSet::new(), now).unwrap();
        assert_eq!(usage, CacheUsage { used_bytes: 1800, file_count: 2, partial_bytes: 300, ..Default::default() });
        assert_eq!(
            fx.files(),
            ["Song [Live].mp3", "aaa [youtube-aaa].webm", "notes.txt", "youtube-fresh.webm.part", "youtube-orphan.webm"]
        );
        assert!(fx.cache.exists(&fx.conn, id).unwrap());
    }

    #[test]
    fn files_deleted_outside_the_app_are_forgotten() {
        let fx = fixture("forget");
        let id = fx.song("aaa", 10, now());
        fs::remove_file(fx.dir.join("aaa [youtube-aaa].webm")).unwrap();
        assert!(!fx.cache.exists(&fx.conn, id).unwrap(), "get notices the missing file");
        assert!(index::get(&fx.conn, id).unwrap().is_none());

        let id2 = fx.song("bbb", 10, now());
        fs::remove_file(fx.dir.join("bbb [youtube-bbb].webm")).unwrap();
        fx.cache.sync(&fx.conn, &HashSet::new(), now()).unwrap();
        assert!(index::get(&fx.conn, id2).unwrap().is_none(), "sync notices too");
    }

    #[test]
    fn over_the_limit_removes_least_recently_played_first_and_never_the_kept_song() {
        let fx = fixture("evict");
        let now = now();
        fx.song("old", 400, now - 3 * DAY);
        fx.song("mid", 400, now - 2 * DAY);
        fx.song("new", 400, now - DAY);
        // 1200 bytes, limit 800: one must go. "old" is the oldest, but it's the song about to play.
        let usage = fx.cache.maintain(&fx.conn, &size_only(800), Some("youtube-old"), now).unwrap();
        assert_eq!(usage.used_bytes, 800);
        assert_eq!(fx.files(), ["new [youtube-new].webm", "old [youtube-old].webm"]);
    }

    #[test]
    fn songs_no_longer_in_the_database_go_before_any_played_song() {
        let fx = fixture("orphans");
        let now = now();
        fx.song("played", 400, now - 10 * DAY);
        fs::write(fx.dir.join("youtube-orphan.webm"), vec![0u8; 400]).unwrap();
        fx.cache.maintain(&fx.conn, &size_only(500), None, now).unwrap();
        assert_eq!(fx.files(), ["played [youtube-played].webm"]);
    }

    #[test]
    fn under_the_limit_nothing_is_removed() {
        let fx = fixture("under");
        fx.song("a", 100, now());
        fx.cache.maintain(&fx.conn, &size_only(1000), None, now()).unwrap();
        assert_eq!(fx.files(), ["a [youtube-a].webm"]);
    }

    #[test]
    fn touch_protects_a_song_from_eviction() {
        let fx = fixture("touch");
        let now = now();
        fx.song("a", 400, now - 3 * DAY);
        fx.song("b", 400, now - 2 * DAY);
        fx.cache.touch(&fx.conn, "youtube", "a", now).unwrap(); // just replayed "a"
        fx.cache.maintain(&fx.conn, &size_only(500), None, now).unwrap();
        assert_eq!(fx.files(), ["a [youtube-a].webm"]);
    }

    #[test]
    fn remove_deletes_finished_and_partial_files_of_one_song() {
        let fx = fixture("remove");
        let id = fx.song("a", 10, now());
        fs::write(fx.dir.join("youtube-a.m4a.part"), b"x").unwrap();
        fx.song("b", 10, now());
        assert!(fx.cache.remove(&fx.conn, "youtube", "a").unwrap());
        assert_eq!(fx.files(), ["b [youtube-b].webm"]);
        assert!(index::get(&fx.conn, id).unwrap().is_none());
        assert!(!fx.cache.remove(&fx.conn, "youtube", "a").unwrap(), "nothing left");
    }

    #[test]
    fn clear_removes_only_cache_files() {
        let fx = fixture("clear");
        fx.song("a", 100, now());
        fs::write(fx.dir.join("youtube-b.webm.part"), vec![0u8; 50]).unwrap();
        fs::write(fx.dir.join("Holiday photos.zip"), b"precious").unwrap();
        fs::create_dir_all(fx.dir.join(".yt-dlp-cache")).unwrap();
        assert_eq!(fx.cache.clear(&fx.conn).unwrap(), 150);
        assert_eq!(fx.files(), [".yt-dlp-cache", "Holiday photos.zip"]);
        assert_eq!(fx.cache.sync(&fx.conn, &HashSet::new(), now()).unwrap().used_bytes, 0);
    }

    #[test]
    fn a_chosen_location_gets_its_own_subfolder_and_the_old_cache_is_cleared() {
        let fx = fixture("move");
        fx.song("a", 100, now());
        let chosen = std::env::temp_dir().join(format!("tunewell-chosen-{}", std::process::id()));
        let _ = fs::remove_dir_all(&chosen);
        fs::create_dir_all(&chosen).unwrap();
        fs::write(chosen.join("my file.txt"), b"keep").unwrap();

        fx.cache.set_location(&fx.conn, Some(&chosen)).unwrap();
        assert_eq!(fx.cache.dir(), chosen.join(SUBFOLDER));
        assert!(!fx.cache.is_default());
        assert!(fx.files().is_empty(), "old cache cleared");
        assert!(chosen.join("my file.txt").exists(), "the user's files are untouched");
        assert!(!chosen.join(SUBFOLDER).join(".tunewell-write-test").exists());

        fx.cache.set_location(&fx.conn, None).unwrap();
        assert!(fx.cache.is_default());
    }

    #[test]
    fn rejects_relative_locations() {
        let fx = fixture("relative");
        assert!(fx.cache.set_location(&fx.conn, Some(Path::new("music"))).is_err());
        assert!(fx.cache.is_default());
    }
}
