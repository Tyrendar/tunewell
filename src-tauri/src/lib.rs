mod audio;
pub mod cache;
mod commands;
mod library;
mod native_player;
mod offline;
mod playlists;
mod recommendations;
pub mod settings;
// Phones have no tray or windows to manage: same functions, no-ops.
#[cfg_attr(mobile, path = "tray_mobile.rs")]
mod tray;
pub mod db;
pub mod source;

use source::MusicSource;
use std::sync::{Arc, Mutex};
use tauri::Manager;

/// File name of the library database inside the app data directory
/// (on Windows: %APPDATA%\com.personal.tunewell\).
const DB_FILE: &str = "tunewell.db";

#[cfg(target_os = "android")]
struct PythonPlugin(Arc<tauri::plugin::PluginHandle<tauri::Wry>>);

/// The music source: the Python service as child processes (desktop), or embedded in the app (Android).
/// Android: requests the search service runs at once.
#[cfg(target_os = "android")]
const SOURCE_REQUESTS_AT_ONCE: usize = 4;

fn music_source(app: &tauri::App) -> Arc<dyn MusicSource> {
    #[cfg(target_os = "android")]
    {
        use source::android::PythonService;
        let plugin = app.state::<PythonPlugin>().0.clone();
        Arc::new(
            source::youtube::YouTubeSource::with_services(
                // Search, artist pages, recommendations: a few at once, so searching never waits
                // behind the artist pages recommendations ask for.
                PythonService::with_slots("source", plugin.clone(), SOURCE_REQUESTS_AT_ONCE),
                PythonService::new("audio", plugin.clone()),
            )
            // Music info lookups wait on rate limits: their own lane, so searching never waits.
            .with_metadata_service(PythonService::new("metadata", plugin)),
        )
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Arc::new(source::youtube::YouTubeSource::from_environment())
    }
}

/// Application entry point. Commands and services are registered here as
/// later milestones add them.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
    let builder = tauri::Builder::default();
    // Android: the Python music service is embedded in the app, reached through this plugin.
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("python")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.personal.tunewell", "PythonPlugin")?;
                app.manage(PythonPlugin(Arc::new(handle)));
                Ok(())
            })
            .build(),
    );
    // Android: playback in a native media service (background, notification, lock screen).
    #[cfg(target_os = "android")]
    let builder = builder.plugin(native_player::plugin()).plugin(native_player::system_bars_plugin());
    // Must be first: a second launch hands over to this one, which shows its window.
    // (Android itself keeps a single instance.)
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        log::info!("second launch: showing the running window");
        tray::show_main_window(app);
    }));
    builder
        // Log files: %LOCALAPPDATA%\com.personal.tunewell\logs\tunewell.log, at most 3 x 1 MB.
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: Some("tunewell".into()) }),
                ])
                .max_file_size(1_000_000)
                .rotation_strategy(RotationStrategy::KeepSome(3))
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .on_window_event(tray::on_window_event)
        .setup(|app| {
            log::info!("Tunewell {} starting", app.package_info().version);
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join(DB_FILE);
            let conn = db::open(&db_path)?;
            // Audio cache: the default folder, or the location chosen in Settings.
            // (Android may wipe its cache dir when storage runs low, so it keeps songs in app data.)
            #[cfg(desktop)]
            let default_dir = app.path().app_cache_dir()?.join("audio");
            #[cfg(mobile)]
            let default_dir = data_dir.join("audio");
            std::fs::create_dir_all(&default_dir)?;
            let chosen = settings::get(&conn, settings::CACHE_LOCATION)?.map(std::path::PathBuf::from);
            let music_source = music_source(app);
            let cache = Arc::new(cache::CacheManager::new(default_dir, chosen, vec![music_source.id().to_string()]));
            // Everything the UI's commands need is available at once: the page may ask for
            // favorites or a playlist while the startup upkeep below is still going.
            app.manage(cache.clone());
            app.manage(db::Db(Mutex::new(conn)));
            app.manage(commands::SourceState::new(music_source.clone()));
            // Startup upkeep (it reads every cached file): on its own connection, in the
            // background, so it never holds up the library (the database allows both at once).
            let upkeep_source = music_source.clone();
            std::thread::spawn(move || startup_upkeep(&db_path, &cache, upkeep_source.as_ref()));
            tray::create(app.handle());
            // The window starts hidden and is shown when the UI reports it's ready
            // (no flash of unstyled content). Safety net: show it anyway after 5 s.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(5));
                tray::reveal_on_start(&handle);
            });
            // The source service starts lazily on the first request.
            // Start the music services in the background so the first search is quick.
            std::thread::spawn(move || music_source.warm_up());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::source_search,
            commands::source_info,
            commands::source_find_artist,
            commands::source_get_artist,
            commands::source_get_album,
            commands::source_get_channel,
            commands::source_channel_uploads,
            commands::source_search_all,
            commands::source_get_playlist,
            commands::source_similar_tracks,
            commands::source_discover,
            commands::source_updates,
            commands::cache_download,
            commands::cache_downloads,
            commands::cache_downloaded,
            commands::source_playlist_read_start,
            commands::source_playlist_read_status,
            commands::source_playlist_read_cancel,
            commands::settings_get,
            commands::settings_set,
            commands::app_ready,
            commands::state_get,
            commands::state_set,
            commands::log_dir,
            commands::library_record_skip,
            commands::recommendation_signals,
            commands::taste_exclusions,
            commands::taste_exclude_track,
            commands::taste_exclude_playlist,
            commands::system_now_playing,
            commands::source_get_track,
            commands::player_prepare,
            commands::player_video,
            commands::player_skip_segments,
            commands::player_lyrics,
            commands::player_translate,
            commands::offline_kept,
            commands::offline_keep,
            commands::offline_stop,
            commands::offline_sync,
            commands::cache_remove_tracks,
            commands::cache_remove_collection,
            commands::player_invalidate,
            commands::player_prefetch,
            commands::taste_events,
            commands::taste_intent,
            commands::metadata_lookup,
            commands::source_browse,
            commands::player_audio_quality,
            commands::metadata_save_artist,
            commands::metadata_save_track,
            commands::metadata_failed,
            commands::metadata_status,
            commands::metadata_user_tag,
            commands::metadata_artists,
            commands::metadata_tracks,
            commands::cache_get_info,
            commands::cache_set_max_bytes,
            commands::cache_set_expire_days,
            commands::cache_set_location,
            commands::cache_clear,
            commands::library_track_started,
            commands::library_play_counted,
            commands::library_list,
            commands::library_remove,
            commands::history_update,
            commands::history_list,
            commands::favorites_list,
            commands::favorites_add,
            commands::favorites_remove,
            commands::playlists_list,
            commands::playlists_get,
            commands::playlists_create,
            commands::playlists_rename,
            commands::playlists_delete,
            commands::playlists_mark_played,
            commands::playlists_import,
            commands::playlists_previous_import,
            commands::import_search,
            commands::playlists_add_track,
            commands::playlists_remove_entry,
            commands::playlists_remove_duplicates,
            commands::playlists_containing,
            commands::playlists_move_entry,
            native_player::native_player,
            native_player::system_bars
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tunewell");
}

/// Tidies the cache (indexes new files, expires long-unplayed songs) and fills in artwork
/// sizes for songs saved before there were two. Problems are logged: the app works without.
fn startup_upkeep(db_path: &std::path::Path, cache: &cache::CacheManager, source: &dyn source::MusicSource) {
    let started = std::time::Instant::now();
    let conn = match db::open(db_path) {
        Ok(conn) => conn,
        Err(e) => return log::warn!("startup upkeep: couldn't open the database: {e}"),
    };
    let now = db::now_ms();
    if let Err(e) = cache::CachePolicy::from_settings(&conn, now).and_then(|p| cache.maintain(&conn, &p, None, now)) {
        log::warn!("cache check at startup failed: {e}");
    }
    match db::tracks::backfill_artwork_sizes(&conn, source.id(), |url| source.artwork_sizes(url)) {
        Ok(0) => {}
        Ok(n) => log::info!("artwork: upgraded {n} saved songs to two sizes"),
        Err(e) => log::warn!("artwork upgrade failed: {e}"),
    }
    log::info!("startup upkeep took {} ms", started.elapsed().as_millis());
}
