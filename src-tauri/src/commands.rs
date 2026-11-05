//! Tauri commands: the bridge the UI calls through `invoke`.

use crate::audio::{self, PreparedAudio};
use crate::cache::{CacheManager, CachePolicy, CacheUsage};
use crate::settings;
use crate::db::models::{FavoriteTrack, HistoryEntry, Track};
use crate::db::tracks::{self, LibraryOrder};
use crate::db::{self, favorites, history, playlists, Db, DbError};

const FOUR_WEEKS_MS: i64 = 28 * 24 * 60 * 60 * 1000;
use crate::library;
use crate::playlists::{self as playlist_ops, PlaylistDetail, PlaylistImport, PlaylistSummary, PreviousImport};
use crate::source::{ErrorCode, MusicSource, SearchResult, SourceError, SourceTrack};
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use tauri::{AppHandle, Manager, State};

/// The active music source, shared by all commands.
pub struct SourceState {
    pub source: Arc<dyn MusicSource>,
    pub search_gate: Arc<LatestOnly>,
    /// Loading track B while track A is still waiting to download skips A.
    pub audio_gate: Arc<LatestOnly>,
}

impl SourceState {
    pub fn new(source: Arc<dyn MusicSource>) -> Self {
        Self { source, search_gate: Arc::default(), audio_gate: Arc::default() }
    }
}

#[tauri::command]
pub async fn source_search(state: State<'_, SourceState>, query: String) -> Result<Vec<SearchResult>, SourceError> {
    let (source, gate) = (state.source.clone(), state.search_gate.clone());
    let ticket = gate.ticket(); // taken on arrival, so ticket order = request order
    blocking(move || gate.run(ticket, || source.search(&query))).await
}

/// Makes a track playable: from the cache if it's there, otherwise streamed while it downloads.
/// Before that, the cache is tidied and kept under its limit (never removing this song).
#[tauri::command]
pub async fn player_prepare(
    app: AppHandle,
    state: State<'_, SourceState>,
    cache: State<'_, Arc<CacheManager>>,
    track: SourceTrack,
) -> Result<PreparedAudio, SourceError> {
    if track.source != state.source.id() {
        return Err(SourceError::new(ErrorCode::InvalidRequest, format!("unknown source: {}", track.source)));
    }
    let (music_source, gate, cache) = (state.source.clone(), state.audio_gate.clone(), cache.inner().clone());
    let ticket = gate.ticket();
    blocking(move || {
        gate.run(ticket, || {
            let source_id = track.source_id.trim();
            let key = format!("{}-{}", music_source.id(), source_id);
            // Cache upkeep must never stop a song from playing: problems are logged, not returned.
            if let Err(e) = with_conn(&app, |conn| {
                let now = db::now_ms();
                cache.maintain(conn, &CachePolicy::from_settings(conn, now)?, Some(&key), now).map(|_| ())
            }) {
                log::warn!("cache maintenance failed: {e}");
            }
            let prepared = audio::prepare(music_source.as_ref(), &cache.dir(), &track).inspect_err(|e| {
                if e.code != ErrorCode::Superseded {
                    log::warn!("couldn't play {} ({source_id}): {:?} {}", track.title, e.code, e.message);
                }
            })?;
            if prepared.cached {
                let _ = with_conn(&app, |conn| cache.touch(conn, &track.source, source_id, db::now_ms()));
            }
            Ok(prepared)
        })
    })
    .await
}

/// Parts of a song to skip (SponsorBlock). Only a hash prefix of its id leaves the device.
#[tauri::command]
pub async fn player_skip_segments(state: State<'_, SourceState>, source_id: String) -> Result<Vec<crate::source::SkipSegment>, SourceError> {
    let source = state.source.clone();
    blocking(move || source.skip_segments(&source_id)).await
}

/// The quality songs are played in from now on (Android: per network, Settings > Playback).
#[tauri::command]
pub async fn player_audio_quality(state: State<'_, SourceState>, quality: String) -> Result<(), SourceError> {
    let source = state.source.clone();
    blocking(move || source.set_audio_quality(&quality)).await
}

/// Genres and moods, charts and podcasts on the music source (see `MusicSource::browse`).
#[tauri::command]
pub async fn source_browse(state: State<'_, SourceState>, kind: String, params: serde_json::Value) -> Result<serde_json::Value, SourceError> {
    let source = state.source.clone();
    blocking(move || source.browse(&kind, params)).await
}

/// Looks an artist or song up on MusicBrainz and Last.fm (in the music service): raw tags,
/// similar artists, release year. The app interprets and saves the answer.
#[tauri::command]
pub async fn metadata_lookup(state: State<'_, SourceState>, kind: String, params: serde_json::Value) -> Result<serde_json::Value, SourceError> {
    let source = state.source.clone();
    blocking(move || source.metadata(&kind, params)).await
}

#[tauri::command]
pub async fn metadata_save_artist(app: AppHandle, found: db::meta::ArtistLookup) -> Result<(), CommandError> {
    with_db(app, move |conn| db::meta::save_artist(conn, &found, db::now_ms())).await
}

#[tauri::command]
pub async fn metadata_save_track(app: AppHandle, found: db::meta::TrackLookup) -> Result<(), CommandError> {
    with_db(app, move |conn| db::meta::save_track(conn, &found, db::now_ms())).await
}

/// A lookup failed (offline, rate limited): not again before `retry_at`.
#[tauri::command]
pub async fn metadata_failed(app: AppHandle, kind: db::meta::Kind, key: String, name: String, retry_at: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| db::meta::mark_failed(conn, kind, &key, &name, retry_at)).await
}

#[tauri::command]
pub async fn metadata_status(app: AppHandle, kind: db::meta::Kind, keys: Vec<String>) -> Result<Vec<db::meta::Status>, CommandError> {
    with_db(app, move |conn| db::meta::status(conn, kind, &keys)).await
}

/// Your genre correction on an artist: `on` adds the tag, false removes it, None takes the correction back.
#[tauri::command]
pub async fn metadata_user_tag(app: AppHandle, key: String, name: String, tag: String, kind: String, on: Option<bool>) -> Result<(), CommandError> {
    with_db(app, move |conn| match on {
        Some(on) => db::meta::set_user_tag(conn, &key, &name, &tag, &kind, on),
        None => db::meta::clear_user_tag(conn, &key, &tag),
    })
    .await
}

#[tauri::command]
pub async fn metadata_artists(app: AppHandle) -> Result<Vec<db::meta::ArtistMeta>, CommandError> {
    with_db(app, db::meta::artists).await
}

#[tauri::command]
pub async fn metadata_tracks(app: AppHandle, keys: Vec<String>) -> Result<Vec<db::meta::TrackMeta>, CommandError> {
    with_db(app, move |conn| db::meta::tracks(conn, &keys)).await
}

/// A song's lyrics, or the subtitles of anything else (`language`: other subtitles).
#[tauri::command]
pub async fn player_lyrics(state: State<'_, SourceState>, source_id: String, language: Option<String>) -> Result<crate::source::Lyrics, SourceError> {
    let source = state.source.clone();
    blocking(move || source.lyrics(&source_id, language.as_deref())).await
}

/// Lyrics or subtitle lines translated into `target` (a language code), one by one.
#[tauri::command]
pub async fn player_translate(state: State<'_, SourceState>, texts: Vec<String>, target: String) -> Result<crate::source::Translation, SourceError> {
    let source = state.source.clone();
    blocking(move || source.translate(&texts, &target)).await
}

/// The playing song's video, shown muted alongside its audio (podcast pictures, music videos).
#[tauri::command]
pub async fn player_video(
    state: State<'_, SourceState>,
    cache: State<'_, Arc<CacheManager>>,
    track: SourceTrack,
) -> Result<crate::source::VideoStream, SourceError> {
    if track.source != state.source.id() {
        return Err(SourceError::new(ErrorCode::InvalidRequest, format!("unknown source: {}", track.source)));
    }
    let (music_source, dir) = (state.source.clone(), cache.dir());
    blocking(move || audio::video(music_source.as_ref(), &dir, &track)).await
}

/// Downloads the song that will probably play next, so it starts without a pause.
/// Best-effort: failures are logged, never shown (the song will simply load when played).
#[tauri::command]
pub async fn player_prefetch(
    state: State<'_, SourceState>,
    cache: State<'_, Arc<CacheManager>>,
    track: SourceTrack,
) -> Result<(), SourceError> {
    if track.source != state.source.id() {
        return Err(SourceError::new(ErrorCode::InvalidRequest, format!("unknown source: {}", track.source)));
    }
    let (music_source, dir) = (state.source.clone(), cache.dir());
    blocking(move || {
        let source_id = track.source_id.trim();
        let basename = crate::cache::file_stem(&track.title, track.artist.as_deref(), music_source.id(), source_id);
        if let Err(e) = music_source.prefetch(source_id, &dir, &basename) {
            log::info!("prefetch of {} skipped: {:?} {}", track.title, e.code, e.message);
        }
        Ok(())
    })
    .await
}

/// Downloads songs for offline listening (e.g. a whole playlist) into the cache, in the
/// background, one at a time, never competing with playback. Answers the queue's status.
#[tauri::command]
pub async fn cache_download(
    state: State<'_, SourceState>,
    cache: State<'_, Arc<CacheManager>>,
    tracks: Vec<SourceTrack>,
) -> Result<serde_json::Value, SourceError> {
    let (music_source, dir) = (state.source.clone(), cache.dir());
    let items = download_items(music_source.as_ref(), tracks.iter().map(|t| (t.source.as_str(), t.source_id.as_str(), t.title.as_str(), t.artist.as_deref())));
    blocking(move || music_source.downloads("add", serde_json::json!({ "dest_dir": dir, "items": items }))).await
}

/// Songs as the download queue wants them (other sources' songs left out).
fn download_items<'a>(source: &dyn MusicSource, songs: impl IntoIterator<Item = (&'a str, &'a str, &'a str, Option<&'a str>)>) -> Vec<serde_json::Value> {
    songs
        .into_iter()
        .filter(|(song_source, ..)| *song_source == source.id())
        .map(|(_, source_id, title, artist)| {
            let id = source_id.trim();
            serde_json::json!({ "source_id": id, "basename": crate::cache::file_stem(title, artist, source.id(), id) })
        })
        .collect()
}

/// Queues the songs of every playlist kept offline (and Favorites, if kept) that aren't
/// downloaded yet: the queue skips downloaded and queued ones. Runs in the background after
/// anything that can add songs to them; problems are logged. `cancel_first`: drop the queue
/// first (a playlist stopped being kept).
fn sync_offline(app: &AppHandle, cancel_first: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let source = app.state::<SourceState>().source.clone();
        if cancel_first {
            if let Err(e) = source.downloads("cancel", serde_json::json!({})) {
                log::warn!("couldn't stop the downloads: {}", e.message);
            }
        }
        let songs = match with_conn(&app, crate::offline::kept_tracks) {
            Ok(songs) if !songs.is_empty() => songs,
            Ok(_) => return,
            Err(e) => return log::warn!("couldn't read the playlists kept offline: {e}"),
        };
        let dir = app.state::<Arc<CacheManager>>().dir();
        let items = download_items(source.as_ref(), songs.iter().map(|t| (t.source.as_str(), t.source_id.as_str(), t.title.as_str(), t.artist_name.as_deref())));
        if let Err(e) = source.downloads("add", serde_json::json!({ "dest_dir": dir, "items": items })) {
            log::warn!("couldn't queue the songs kept offline: {}", e.message);
        }
    });
}

/// Which playlists (and whether Favorites) are kept for offline listening.
#[tauri::command]
pub async fn offline_kept(app: AppHandle) -> Result<crate::offline::Kept, CommandError> {
    with_db(app, crate::offline::kept).await
}

/// Keeps a playlist (or Favorites: no id) downloaded: its songs now, and any added later.
#[tauri::command]
pub async fn offline_keep(app: AppHandle, playlist_id: Option<i64>) -> Result<crate::offline::Kept, CommandError> {
    let handle = app.clone();
    let kept = with_db(app, move |conn| {
        crate::offline::set_kept(conn, playlist_id, true)?;
        crate::offline::kept(conn)
    })
    .await?;
    sync_offline(&handle, false);
    Ok(kept)
}

/// Stops downloading a playlist (or Favorites: no id): it's no longer kept, so nothing more
/// is downloaded for it; the songs already downloaded stay. Other kept playlists go on.
#[tauri::command]
pub async fn offline_stop(app: AppHandle, playlist_id: Option<i64>) -> Result<crate::offline::Kept, CommandError> {
    let handle = app.clone();
    let kept = with_db(app, move |conn| {
        crate::offline::set_kept(conn, playlist_id, false)?;
        crate::offline::kept(conn)
    })
    .await?;
    sync_offline(&handle, true);
    Ok(kept)
}

/// Downloads what the kept playlists are missing (at startup: songs that failed offline,
/// or that were removed from the cache some other way).
#[tauri::command]
pub async fn offline_sync(app: AppHandle) -> Result<(), CommandError> {
    sync_offline(&app, false);
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongRef {
    pub source: String,
    pub source_id: String,
}

/// What removing songs from the cache did.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheRemoval {
    /// Songs whose files were deleted.
    pub removed: u64,
    pub freed_bytes: u64,
    /// Songs left alone because a downloaded playlist (or Favorites) keeps them.
    pub kept: Vec<KeptSong>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptSong {
    pub source: String,
    pub source_id: String,
    pub title: String,
    /// The collections keeping it ("Favorites", playlist names).
    pub by: Vec<String>,
}

/// Deletes songs' cached copies (downloads included). `except`: the collection being
/// removed, whose own keeping doesn't count. Songs another kept collection holds stay.
fn remove_from_cache(
    conn: &rusqlite::Connection,
    cache: &CacheManager,
    songs: impl IntoIterator<Item = (String, String)>,
    except: Option<crate::offline::Collection>,
) -> db::Result<CacheRemoval> {
    let mut result = CacheRemoval::default();
    let mut remove = std::collections::HashSet::new();
    for (source, source_id) in songs {
        if let Some(track) = tracks::find_by_source(conn, &source, &source_id)? {
            let by = crate::offline::keepers(conn, track.id, except)?;
            if !by.is_empty() {
                result.kept.push(KeptSong { source, source_id, title: track.title, by });
                continue;
            }
        }
        remove.insert((source, source_id));
    }
    (result.removed, result.freed_bytes) = cache.remove_many(conn, &remove)?;
    Ok(result)
}

/// Removes songs from the cache (their downloads), e.g. from a song's menu.
#[tauri::command]
pub async fn cache_remove_tracks(app: AppHandle, cache: State<'_, Arc<CacheManager>>, songs: Vec<SongRef>) -> Result<CacheRemoval, CommandError> {
    let cache = cache.inner().clone();
    with_db(app, move |conn| remove_from_cache(conn, &cache, songs.into_iter().map(|s| (s.source, s.source_id)), None)).await
}

/// Stops keeping a playlist (or Favorites: no id) offline and removes its songs from the
/// cache, except songs another kept playlist holds.
#[tauri::command]
pub async fn cache_remove_collection(
    app: AppHandle,
    cache: State<'_, Arc<CacheManager>>,
    playlist_id: Option<i64>,
) -> Result<CacheRemoval, CommandError> {
    let (cache, handle) = (cache.inner().clone(), app.clone());
    let (result, was_kept) = with_db(app, move |conn| {
        let kept = crate::offline::kept(conn)?;
        let was_kept = playlist_id.map_or(kept.favorites, |id| kept.playlist_ids.contains(&id));
        crate::offline::set_kept(conn, playlist_id, false)?;
        let songs = crate::offline::tracks_of(conn, playlist_id)?;
        let result = remove_from_cache(conn, &cache, songs.into_iter().map(|t| (t.source, t.source_id)), Some(playlist_id))?;
        Ok((result, was_kept))
    })
    .await?;
    // Its songs may still be queued: start the queue over with what's still kept.
    if was_kept {
        sync_offline(&handle, true);
    }
    Ok(result)
}

/// The offline-download queue: "status" or "cancel" (stops the songs not downloaded yet).
#[tauri::command]
pub async fn cache_downloads(state: State<'_, SourceState>, action: String) -> Result<serde_json::Value, SourceError> {
    if action != "status" && action != "cancel" {
        return Err(SourceError::new(ErrorCode::InvalidRequest, format!("unknown action: {action}")));
    }
    let source = state.source.clone();
    blocking(move || source.downloads(&action, serde_json::json!({}))).await
}

/// The songs available offline, as `<source>-<id>` keys.
#[tauri::command]
pub async fn cache_downloaded(cache: State<'_, Arc<CacheManager>>) -> Result<Vec<String>, SourceError> {
    let cache = cache.inner().clone();
    blocking(move || Ok(cache.downloaded_keys())).await
}

/// The cached copy of a track failed to play: delete it so the next attempt downloads it fresh.
#[tauri::command]
pub async fn player_invalidate(
    app: AppHandle,
    cache: State<'_, Arc<CacheManager>>,
    source: String,
    source_id: String,
) -> Result<bool, CommandError> {
    let cache = cache.inner().clone();
    with_db(app, move |conn| cache.remove(conn, &source, &source_id)).await
}

// ---- Cache settings ----------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheInfo {
    /// The folder the cache uses.
    pub dir: String,
    pub is_default: bool,
    pub max_bytes: i64,
    /// Songs not played for this many days are removed (0: never).
    pub expire_days: i64,
    /// Playlists played or edited within this many days protect their songs.
    pub playlist_in_use_days: i64,
    #[serde(flatten)]
    pub usage: CacheUsage,
}

fn cache_info(cache: &CacheManager, conn: &rusqlite::Connection) -> db::Result<CacheInfo> {
    let now = db::now_ms();
    let policy = CachePolicy::from_settings(conn, now)?;
    let usage = cache.sync(conn, &policy.protected, now)?;
    Ok(CacheInfo {
        dir: cache.dir().to_string_lossy().into_owned(),
        is_default: cache.is_default(),
        max_bytes: settings::cache_max_bytes(conn)?,
        expire_days: settings::cache_expire_days(conn)?,
        playlist_in_use_days: settings::PLAYLIST_IN_USE_DAYS,
        usage,
    })
}

/// Applies the current policy now (after a setting changed).
fn apply_policy(cache: &CacheManager, conn: &rusqlite::Connection) -> db::Result<()> {
    let now = db::now_ms();
    cache.maintain(conn, &CachePolicy::from_settings(conn, now)?, None, now).map(|_| ())
}

#[tauri::command]
pub async fn cache_get_info(app: AppHandle, cache: State<'_, Arc<CacheManager>>) -> Result<CacheInfo, CommandError> {
    let cache = cache.inner().clone();
    with_db(app, move |conn| cache_info(&cache, conn)).await
}

/// Sets the size limit and immediately trims the cache to it.
#[tauri::command]
pub async fn cache_set_max_bytes(
    app: AppHandle,
    cache: State<'_, Arc<CacheManager>>,
    max_bytes: i64,
) -> Result<CacheInfo, CommandError> {
    if max_bytes < settings::MIN_CACHE_MAX_BYTES {
        return Err(CommandError { code: "invalid_request", message: "The cache limit must be at least 100 MB.".into() });
    }
    let cache = cache.inner().clone();
    with_db(app, move |conn| {
        settings::set(conn, settings::CACHE_MAX_BYTES, &max_bytes.to_string())?;
        apply_policy(&cache, conn)?;
        cache_info(&cache, conn)
    })
    .await
}

/// Sets how long unplayed songs stay cached (0 = forever) and applies it now.
#[tauri::command]
pub async fn cache_set_expire_days(
    app: AppHandle,
    cache: State<'_, Arc<CacheManager>>,
    days: i64,
) -> Result<CacheInfo, CommandError> {
    if !settings::CACHE_EXPIRE_CHOICES.contains(&days) {
        return Err(CommandError { code: "invalid_request", message: format!("Unsupported period: {days} days.") });
    }
    let cache = cache.inner().clone();
    with_db(app, move |conn| {
        settings::set(conn, settings::CACHE_EXPIRE_DAYS, &days.to_string())?;
        apply_policy(&cache, conn)?;
        cache_info(&cache, conn)
    })
    .await
}

/// Moves the cache to a chosen folder (None: back to the default). The old cache is cleared.
#[tauri::command]
pub async fn cache_set_location(
    app: AppHandle,
    cache: State<'_, Arc<CacheManager>>,
    location: Option<String>,
) -> Result<CacheInfo, CommandError> {
    let cache = cache.inner().clone();
    with_db(app, move |conn| {
        let chosen = location.as_deref().map(std::path::Path::new);
        cache.set_location(conn, chosen).map_err(DbError::Message)?;
        match &location {
            Some(path) => settings::set(conn, settings::CACHE_LOCATION, path)?,
            None => settings::remove(conn, settings::CACHE_LOCATION)?,
        }
        cache_info(&cache, conn)
    })
    .await
}

#[tauri::command]
pub async fn cache_clear(app: AppHandle, cache: State<'_, Arc<CacheManager>>) -> Result<CacheInfo, CommandError> {
    let cache = cache.inner().clone();
    with_db(app, move |conn| {
        cache.clear(conn)?;
        cache_info(&cache, conn)
    })
    .await
}

/// The library database. A request can arrive while the app is still starting (the page
/// loads alongside): it waits for the database for a while rather than failing.
fn db_state(app: &AppHandle) -> db::Result<State<'_, Db>> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        if let Some(db) = app.try_state::<Db>() {
            return Ok(db);
        }
        if std::time::Instant::now() > deadline {
            return Err(DbError::Message("the library isn't ready yet".into()));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// Runs a short database operation on the current thread (already off the async runtime).
fn with_conn<T, F: FnOnce(&rusqlite::Connection) -> db::Result<T>>(app: &AppHandle, work: F) -> db::Result<T> {
    let db = db_state(app)?;
    let asked = std::time::Instant::now();
    let conn = db.0.lock().unwrap_or_else(PoisonError::into_inner);
    let waited = asked.elapsed();
    let result = work(&conn);
    // Everything waits while the database is held: name what's slow.
    let (held, slow) = (asked.elapsed() - waited, std::time::Duration::from_millis(200));
    if waited > slow || held > slow {
        log::warn!("slow database use: {} waited {} ms, held {} ms", std::any::type_name::<F>(), waited.as_millis(), held.as_millis());
    }
    result
}

/// Search used by imports (matching each imported song). Unlike `source_search`, it isn't
/// "latest only": an import's many searches and the user's own typing must not cancel each other.
#[tauri::command]
pub async fn import_search(state: State<'_, SourceState>, query: String) -> Result<Vec<SearchResult>, SourceError> {
    let source = state.source.clone();
    blocking(move || source.search(&query)).await
}

/// Finds an artist by name (for songs saved without artist ids).
#[tauri::command]
pub async fn source_find_artist(state: State<'_, SourceState>, name: String) -> Result<crate::source::ArtistSummary, SourceError> {
    let source = state.source.clone();
    blocking(move || source.find_artist(&name)).await
}

/// An artist's page. Not "latest only": an artist page and an album can load at the same time.
#[tauri::command]
pub async fn source_get_artist(state: State<'_, SourceState>, artist_id: String) -> Result<crate::source::ArtistPage, SourceError> {
    let source = state.source.clone();
    blocking(move || source.get_artist(&artist_id)).await
}

#[tauri::command]
pub async fn source_get_album(state: State<'_, SourceState>, album_id: String) -> Result<crate::source::Album, SourceError> {
    let source = state.source.clone();
    blocking(move || source.get_album(&album_id)).await
}

/// A channel and the first of its uploads (podcasts, audiobooks, video essays, ...), newest
/// first unless `sort` says "oldest" or "popular".
#[tauri::command]
pub async fn source_get_channel(state: State<'_, SourceState>, channel_id: String, sort: Option<String>) -> Result<crate::source::ChannelPage, SourceError> {
    let source = state.source.clone();
    blocking(move || source.get_channel(&channel_id, sort.as_deref().unwrap_or("newest"))).await
}

/// More of a channel's uploads, as the page scrolls (`token`: the page before's `more`).
#[tauri::command]
pub async fn source_channel_uploads(
    state: State<'_, SourceState>,
    channel_id: String,
    name: String,
    token: String,
) -> Result<crate::source::ChannelUploads, SourceError> {
    let source = state.source.clone();
    blocking(move || source.channel_uploads(&channel_id, &name, &token)).await
}

/// Songs, artists, albums and playlists for the Search page. "Latest only", like source_search:
/// typing quickly abandons searches for words already replaced.
#[tauri::command]
pub async fn source_search_all(state: State<'_, SourceState>, query: String) -> Result<crate::source::SearchAll, SourceError> {
    let (source, gate) = (state.source.clone(), state.search_gate.clone());
    let ticket = gate.ticket();
    blocking(move || gate.run(ticket, || source.search_all(&query))).await
}

/// A public playlist's songs, for browsing it without importing.
#[tauri::command]
pub async fn source_get_playlist(state: State<'_, SourceState>, playlist_id: String) -> Result<crate::source::PlaylistPreview, SourceError> {
    let source = state.source.clone();
    blocking(move || source.get_playlist(&playlist_id)).await
}

/// Songs like this one (for recommendations).
#[tauri::command]
pub async fn source_similar_tracks(state: State<'_, SourceState>, source_id: String) -> Result<Vec<SourceTrack>, SourceError> {
    let source = state.source.clone();
    blocking(move || source.similar_tracks(&source_id)).await
}

/// New releases, trending and top songs (for discovery).
#[tauri::command]
pub async fn source_discover(state: State<'_, SourceState>) -> Result<crate::source::DiscoverFeed, SourceError> {
    let source = state.source.clone();
    blocking(move || source.discover()).await
}

/// The downloader's in-app updater (Android): "status", "check", "auto" or "revert".
#[tauri::command]
pub async fn source_updates(state: State<'_, SourceState>, action: String) -> Result<serde_json::Value, SourceError> {
    let source = state.source.clone();
    blocking(move || source.updates(&action)).await
}

/// Starts reading a public playlist (by link) in the background; poll its status.
#[tauri::command]
pub async fn source_playlist_read_start(state: State<'_, SourceState>, link: String) -> Result<crate::source::PlaylistReadStart, SourceError> {
    let source = state.source.clone();
    blocking(move || source.start_playlist_read(&link)).await
}

#[tauri::command]
pub async fn source_playlist_read_status(state: State<'_, SourceState>, job_id: String) -> Result<crate::source::PlaylistRead, SourceError> {
    let source = state.source.clone();
    blocking(move || source.playlist_read_status(&job_id)).await
}

#[tauri::command]
pub async fn source_playlist_read_cancel(state: State<'_, SourceState>, job_id: String) -> Result<(), SourceError> {
    let source = state.source.clone();
    blocking(move || source.cancel_playlist_read(&job_id)).await
}

/// The active source's identity, for showing where songs come from.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: &'static str,
    pub name: &'static str,
}

#[tauri::command]
pub fn source_info(state: State<'_, SourceState>) -> SourceInfo {
    SourceInfo { id: state.source.id(), name: state.source.display_name() }
}

#[tauri::command]
pub async fn source_get_track(state: State<'_, SourceState>, source_id: String) -> Result<SourceTrack, SourceError> {
    let source = state.source.clone();
    blocking(move || source.get_track(&source_id)).await
}

// ---- Library -------------------------------------------------------------

/// Error shape for database commands (the UI shows `message`; `code` drives behaviour).
#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
}

impl From<DbError> for CommandError {
    fn from(e: DbError) -> Self {
        let code = match e {
            DbError::NotFound(_) => "not_found",
            DbError::Invalid(_) => "invalid_request",
            DbError::Message(_) => "invalid_request",
            DbError::Sqlite(_) | DbError::SchemaTooNew { .. } => "database",
        };
        Self { code, message: e.to_string() }
    }
}

/// Runs a database operation on a worker thread with the shared connection.
async fn with_db<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&rusqlite::Connection) -> db::Result<T> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(move || with_conn(&app, work).map_err(CommandError::from))
    .await
    .unwrap_or_else(|e| Err(CommandError { code: "database", message: format!("background task failed: {e}") }))
}

/// A track started playing: save it to the library. Returns the stored track (with its id).
#[tauri::command]
pub async fn library_track_started(app: AppHandle, track: SourceTrack) -> Result<Track, CommandError> {
    with_db(app, move |conn| library::track_started(conn, &track, db::now_ms())).await
}

/// The track was listened to long enough to count as a play: stats + a new history entry.
#[tauri::command]
pub async fn library_play_counted(
    app: AppHandle,
    track_id: i64,
    started_at: i64,
    listened_ms: i64,
) -> Result<library::PlayRecorded, CommandError> {
    with_db(app, move |conn| library::play_counted(conn, track_id, started_at, listened_ms, db::now_ms())).await
}

/// Listening continued (or ended) for a counted play.
#[tauri::command]
pub async fn history_update(
    app: AppHandle,
    history_id: i64,
    listened_ms: i64,
    completed: bool,
) -> Result<(), CommandError> {
    let completed_at = completed.then(db::now_ms);
    with_db(app, move |conn| library::listening_update(conn, history_id, listened_ms, completed_at)).await
}

/// History, newest first; pass the last entry's `startedAt` as `before` for the next page.
#[tauri::command]
pub async fn history_list(
    app: AppHandle,
    before: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<HistoryEntry>, CommandError> {
    let limit = limit.unwrap_or(100).clamp(1, 500);
    with_db(app, move |conn| history::page(conn, before, limit)).await
}

#[tauri::command]
pub async fn library_list(app: AppHandle, view: String, limit: Option<i64>) -> Result<Vec<Track>, CommandError> {
    let order = match view.as_str() {
        "recently_played" => LibraryOrder::RecentlyPlayed,
        "recently_added" => LibraryOrder::RecentlyAdded,
        "most_played" => LibraryOrder::MostPlayed,
        "most_played_4w" => {
            let since = db::now_ms() - FOUR_WEEKS_MS;
            let limit = limit.unwrap_or(100).clamp(1, 500);
            return with_db(app, move |conn| tracks::most_played_since(conn, since, limit)).await;
        }
        _ => return Err(CommandError { code: "invalid_request", message: format!("unknown library view: {view}") }),
    };
    let limit = limit.unwrap_or(100).clamp(1, 500);
    with_db(app, move |conn| tracks::library(conn, order, limit)).await
}

#[tauri::command]
pub async fn library_remove(app: AppHandle, track_id: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| tracks::remove_from_library(conn, track_id)).await
}

// ---- Favorites -----------------------------------------------------------

#[tauri::command]
pub async fn favorites_list(app: AppHandle) -> Result<Vec<FavoriteTrack>, CommandError> {
    with_db(app, favorites::list).await
}

#[tauri::command]
pub async fn favorites_add(app: AppHandle, track: SourceTrack) -> Result<FavoriteTrack, CommandError> {
    let handle = app.clone();
    let favorite = with_db(app, move |conn| library::favorite(conn, &track, db::now_ms())).await?;
    sync_offline(&handle, false); // Favorites may be kept offline
    Ok(favorite)
}

#[tauri::command]
pub async fn favorites_remove(app: AppHandle, source: String, source_id: String) -> Result<bool, CommandError> {
    with_db(app, move |conn| library::unfavorite(conn, &source, &source_id)).await
}

// ---- Playlists -----------------------------------------------------------

#[tauri::command]
pub async fn playlists_list(app: AppHandle) -> Result<Vec<PlaylistSummary>, CommandError> {
    with_db(app, playlist_ops::summaries).await
}

#[tauri::command]
pub async fn playlists_get(app: AppHandle, playlist_id: i64) -> Result<PlaylistDetail, CommandError> {
    with_db(app, move |conn| playlist_ops::detail(conn, playlist_id)).await
}

#[tauri::command]
pub async fn playlists_create(app: AppHandle, name: String) -> Result<PlaylistSummary, CommandError> {
    with_db(app, move |conn| playlist_ops::create(conn, &name)).await
}

#[tauri::command]
pub async fn playlists_rename(app: AppHandle, playlist_id: i64, name: String) -> Result<(), CommandError> {
    with_db(app, move |conn| playlists::rename(conn, playlist_id, &name)).await
}

/// Creates (or updates) a normal playlist from an import, in one transaction.
#[tauri::command]
pub async fn playlists_import(app: AppHandle, import: PlaylistImport) -> Result<PlaylistSummary, CommandError> {
    let handle = app.clone();
    let summary = with_db(app, move |conn| {
        let summary = playlist_ops::import(conn, &import, db::now_ms())?;
        log::info!(
            "imported {} songs from {} as playlist {} ({})",
            import.entries.len(),
            import.origin_source,
            summary.playlist.id,
            if import.replace_playlist_id.is_some() { "updated" } else { "new" }
        );
        Ok(summary)
    })
    .await?;
    sync_offline(&handle, false); // updating a playlist kept offline downloads its new songs
    Ok(summary)
}

/// A playlist imported earlier from the same origin (to offer updating it), with its matches.
#[tauri::command]
pub async fn playlists_previous_import(
    app: AppHandle,
    source: String,
    origin_id: String,
) -> Result<Option<PreviousImport>, CommandError> {
    with_db(app, move |conn| playlist_ops::previous_import(conn, &source, &origin_id)).await
}

/// The playlist was played from its page: it counts as in use (its songs stay cached).
#[tauri::command]
pub async fn playlists_mark_played(app: AppHandle, playlist_id: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| playlists::mark_played(conn, playlist_id, db::now_ms())).await
}

#[tauri::command]
pub async fn playlists_delete(app: AppHandle, playlist_id: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| playlists::delete(conn, playlist_id)).await
}

#[tauri::command]
pub async fn playlists_add_track(
    app: AppHandle,
    playlist_id: i64,
    track: SourceTrack,
) -> Result<PlaylistSummary, CommandError> {
    let handle = app.clone();
    let summary = with_db(app, move |conn| playlist_ops::add_track(conn, playlist_id, &track)).await?;
    sync_offline(&handle, false); // the playlist may be kept offline
    Ok(summary)
}

/// Removes repeated songs from a playlist (the first of each stays). Returns how many went.
#[tauri::command]
pub async fn playlists_remove_duplicates(app: AppHandle, playlist_id: i64) -> Result<usize, CommandError> {
    with_db(app, move |conn| playlists::remove_duplicates(conn, playlist_id)).await
}

/// The playlists that already have a song, before adding it to another (or the same) one.
#[tauri::command]
pub async fn playlists_containing(app: AppHandle, source: String, source_id: String) -> Result<Vec<playlists::Holding>, CommandError> {
    with_db(app, move |conn| playlists::containing(conn, &source, &source_id)).await
}

#[tauri::command]
pub async fn playlists_remove_entry(app: AppHandle, entry_id: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| playlists::remove_entry(conn, entry_id)).await
}

#[tauri::command]
pub async fn playlists_move_entry(app: AppHandle, entry_id: i64, position: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| playlists::move_entry(conn, entry_id, position)).await
}

/// Sources block on I/O; run them off the async runtime's threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, SourceError> + Send + 'static,
) -> Result<T, SourceError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_else(|e| Err(SourceError::new(ErrorCode::Source, format!("background task failed: {e}"))))
}

/// Runs requests one at a time, skipping any that became stale while waiting.
///
/// The source handles one request at a time and a request can take seconds, so
/// while one runs, several newer ones may queue up (typing a search, clicking
/// through tracks). Only the newest is worth running; the rest return
/// `Superseded` without touching the source.
#[derive(Default)]
pub struct LatestOnly {
    latest: AtomicU64,
    running: Mutex<()>,
}

impl LatestOnly {
    pub fn ticket(&self) -> u64 {
        self.latest.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn run<T>(&self, ticket: u64, work: impl FnOnce() -> Result<T, SourceError>) -> Result<T, SourceError> {
        let _running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        if self.latest.load(Ordering::SeqCst) != ticket {
            return Err(SourceError::new(ErrorCode::Superseded, "a newer request replaced this one"));
        }
        work()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn single_search_runs() {
        let gate = LatestOnly::default();
        let t = gate.ticket();
        assert_eq!(gate.run(t, || Ok(42)).unwrap(), 42);
    }

    #[test]
    fn searches_queued_behind_a_slow_one_collapse_to_the_newest() {
        let gate = Arc::new(LatestOnly::default());
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let (started_tx, started_rx) = mpsc::channel::<()>();

        // A slow search holds the gate until released.
        let first = gate.ticket();
        let g = gate.clone();
        let slow = thread::spawn(move || {
            g.run(first, || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok("first")
            })
        });
        started_rx.recv().unwrap();

        // Two more searches arrive while it runs.
        let (second, third) = (gate.ticket(), gate.ticket());
        let spawn_run = |ticket, label: &'static str| {
            let g = gate.clone();
            thread::spawn(move || g.run(ticket, || Ok(label)))
        };
        let second_handle = spawn_run(second, "second");
        let third_handle = spawn_run(third, "third");
        thread::sleep(Duration::from_millis(50)); // let both block on the gate
        release_tx.send(()).unwrap();

        assert_eq!(slow.join().unwrap().unwrap(), "first", "an already-running search finishes");
        assert_eq!(second_handle.join().unwrap().unwrap_err().code, ErrorCode::Superseded);
        assert_eq!(third_handle.join().unwrap().unwrap(), "third");
    }

    #[test]
    fn superseded_serializes_for_the_ui() {
        let gate = LatestOnly::default();
        let stale = gate.ticket();
        gate.ticket();
        let err = gate.run(stale, || Ok(())).unwrap_err();
        assert_eq!(serde_json::to_value(&err).unwrap()["code"], "superseded");
    }
}

// ---- App settings and system integration ------------------------------------

/// All UI settings as `{ name: value }`.
#[tauri::command]
pub async fn settings_get(app: AppHandle) -> Result<serde_json::Map<String, serde_json::Value>, CommandError> {
    with_db(app, settings::get_all).await
}

/// Changes one setting (checked by kind and range); returns all settings.
#[tauri::command]
pub async fn settings_set(
    app: AppHandle,
    name: String,
    value: serde_json::Value,
) -> Result<serde_json::Map<String, serde_json::Value>, CommandError> {
    with_db(app, move |conn| {
        settings::set_by_name(conn, &name, &value)?;
        settings::get_all(conn)
    })
    .await
}

/// The UI is ready: show the window, unless the app should start minimized.
#[tauri::command]
pub fn app_ready(app: AppHandle) {
    crate::tray::reveal_on_start(&app);
}

/// The current song for the window title and tray tooltip, e.g. "Karma Police - Radiohead" (None: idle).
#[tauri::command]
pub fn system_now_playing(app: AppHandle, text: Option<String>) {
    crate::tray::set_now_playing(&app, text.as_deref());
}

// ---- Saved state and logs ---------------------------------------------------

/// State keys the UI may save between runs.
#[cfg(not(target_os = "android"))]
const STATE_KEYS: &[&str] = &["playback", "recommendations", "following"];
/// Android also keeps its equalizer, sound effects, shuffle and music-info (Last.fm key) settings,
/// what it learned from how recommendations went, the genres you like, the mixes made for you,
/// what you played lately, the audio options (loudness, silence), songs' loudness, and
/// podcasts (where episodes got to, saved shows, chapters, each show's speed).
#[cfg(target_os = "android")]
const STATE_KEYS: &[&str] = &["playback", "recommendations", "following", "eq", "sound", "shuffle", "metadata", "learning", "crowd", "liked_genres", "mixes", "recent_played", "audio_options", "loudness", "episodes", "shows", "chapters", "show_speeds"];

#[tauri::command]
pub async fn state_get(app: AppHandle, key: String) -> Result<Option<serde_json::Value>, CommandError> {
    if !STATE_KEYS.contains(&key.as_str()) {
        return Err(CommandError { code: "invalid_request", message: format!("unknown state: {key}") });
    }
    with_db(app, move |conn| {
        // Unreadable saved state is treated as none (it's only a convenience).
        Ok(db::app_state::get(conn, &key)?.and_then(|raw| serde_json::from_str(&raw).ok()))
    })
    .await
}

#[tauri::command]
pub async fn state_set(app: AppHandle, key: String, value: serde_json::Value) -> Result<(), CommandError> {
    if !STATE_KEYS.contains(&key.as_str()) {
        return Err(CommandError { code: "invalid_request", message: format!("unknown state: {key}") });
    }
    with_db(app, move |conn| db::app_state::set(conn, &key, &value.to_string())).await
}

/// A song was started and abandoned before it counted as a play (negative signal).
#[tauri::command]
pub async fn library_record_skip(app: AppHandle, track_id: i64, listened_ms: i64) -> Result<(), CommandError> {
    with_db(app, move |conn| crate::recommendations::record_skip(conn, track_id, listened_ms, db::now_ms())).await
}

/// Listening signals per song, for building recommendations.
/// Songs and playlists left out of the taste profile.
#[tauri::command]
pub async fn taste_exclusions(app: AppHandle) -> Result<crate::recommendations::Exclusions, CommandError> {
    with_db(app, crate::recommendations::exclusions).await
}

/// Leaves a song out of the taste profile, or takes it back in.
#[tauri::command]
pub async fn taste_exclude_track(app: AppHandle, track: SourceTrack, excluded: bool) -> Result<(), CommandError> {
    with_db(app, move |conn| crate::recommendations::set_track_excluded(conn, &track, excluded, db::now_ms())).await
}

/// Leaves a playlist's songs out of the taste profile, or takes them back in.
#[tauri::command]
pub async fn taste_exclude_playlist(app: AppHandle, playlist_id: i64, excluded: bool) -> Result<(), CommandError> {
    with_db(app, move |conn| crate::recommendations::set_playlist_excluded(conn, playlist_id, excluded)).await
}

/// Everything the taste profile is made of, with times (Android's profile weighs recent listening more).
#[tauri::command]
pub async fn taste_events(app: AppHandle) -> Result<crate::recommendations::TasteEvents, CommandError> {
    with_db(app, |conn| crate::recommendations::taste_events(conn, db::now_ms())).await
}

/// You searched for a song and played it, or queued it yourself (a strong sign of liking it).
#[tauri::command]
pub async fn taste_intent(app: AppHandle, track: crate::source::SourceTrack, kind: String) -> Result<(), CommandError> {
    with_db(app, move |conn| crate::recommendations::record_intent(conn, &track, &kind, db::now_ms())).await
}

#[tauri::command]
pub async fn recommendation_signals(app: AppHandle) -> Result<Vec<crate::recommendations::TrackSignals>, CommandError> {
    with_db(app, |conn| crate::recommendations::signals(conn, db::now_ms())).await
}

/// Folder holding the log files (shown in Settings for troubleshooting).
#[tauri::command]
pub fn log_dir(app: AppHandle) -> Result<String, CommandError> {
    app.path()
        .app_log_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| CommandError { code: "invalid_request", message: e.to_string() })
}
