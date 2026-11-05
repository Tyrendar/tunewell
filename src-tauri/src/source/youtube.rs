//! YouTube as a [`MusicSource`], backed by the Python service in `services/`.
//! This file knows how to start that service; it knows nothing about YouTube's APIs.

use super::{
    Album, ArtistPage, ChannelPage, ChannelUploads, ArtistSummary, ArtworkUrls, AudioStream, DiscoverFeed, ErrorCode, MusicSource, PlaylistPreview, PlaylistRead,
    PlaylistReadStart, SearchAll, SearchResult, Service, Sidecar, SidecarConfig, SidecarError, SkipSegment, Lyrics, SourceError, SourceTrack, Translation, VideoStream,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The service's own HTTP timeout is 10s, so slow networks are reported as
/// `network` errors before this outer limit kills the process.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Opening a stream resolves it with YouTube (typically 2-5 s, including the
/// server reachability check); the download itself continues in the background.
const STREAM_TIMEOUT: Duration = Duration::from_secs(30);
/// Reading a playlist from another service by link (to import it).
const LINK_TIMEOUT: Duration = Duration::from_secs(60);
/// A lookup: several MusicBrainz requests a second apart (and a pause when it's busy), and Last.fm's.
const METADATA_TIMEOUT: Duration = Duration::from_secs(60);
/// Android fetches this many seconds of the next song ahead of time (the rest when it plays).
#[cfg(target_os = "android")]
const PREFETCH_SECONDS: u32 = 30;

/// `S`: how requests reach the Python service (a child process on desktop; on Android,
/// Python embedded in the app).
pub struct YouTubeSource<S: Service = Sidecar> {
    /// Search and metadata.
    service: S,
    /// Streaming and downloads, in a second process so they never block searching.
    audio_service: S,
    /// Music info lookups (MusicBrainz, Last.fm), when they have their own lane: they wait on
    /// rate limits and must never hold up searching. Without it they use `service`.
    metadata_service: Option<S>,
}

impl<S: Service> YouTubeSource<S> {
    /// A source over already connected services (search/metadata, and streaming).
    pub fn with_services(service: S, audio_service: S) -> Self {
        Self { service, audio_service, metadata_service: None }
    }

    /// Music info lookups on a service of their own (Android).
    pub fn with_metadata_service(mut self, service: S) -> Self {
        self.metadata_service = Some(service);
        self
    }
}

impl YouTubeSource {
    pub fn new(config: SidecarConfig) -> Self {
        let audio_config = SidecarConfig { name: "audio", ..config.clone() };
        Self { service: Sidecar::new(config), audio_service: Sidecar::new(audio_config), metadata_service: None }
    }

    /// The development setup: services/.venv Python (or $TUNEWELL_PYTHON).
    /// Packaged builds get their own lookup in Step 19.
    pub fn from_environment() -> Self {
        Self::new(SidecarConfig {
            name: "source",
            program: python_path(),
            args: vec!["-m".into(), "tunewell_source".into()],
            cwd: services_dir(),
            envs: vec![
                ("PYTHONUNBUFFERED".into(), "1".into()),
                ("PYTHONIOENCODING".into(), "utf-8".into()),
                ("PYTHONDONTWRITEBYTECODE".into(), "1".into()),
            ],
        })
    }
}

impl<S: Service> YouTubeSource<S> {
    fn call<T: DeserializeOwned>(&self, method: &str, params: Value) -> Result<T, SourceError> {
        call(&self.service, method, params, REQUEST_TIMEOUT)
    }
}

impl<S: Service> MusicSource for YouTubeSource<S> {
    fn id(&self) -> &'static str {
        "youtube"
    }

    fn display_name(&self) -> &'static str {
        "YouTube Music"
    }

    fn artwork_sizes(&self, url: &str) -> ArtworkUrls {
        ArtworkUrls { small: resize_image_url(url, SMALL_PX), large: resize_image_url(url, LARGE_PX) }
    }

    fn search(&self, query: &str) -> Result<Vec<SearchResult>, SourceError> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let results: Vec<SearchResult> = self.call("search", json!({ "query": query }))?;
        Ok(results.into_iter().map(|t| self.with_artwork_sizes(t)).collect())
    }

    fn get_track(&self, source_id: &str) -> Result<SourceTrack, SourceError> {
        let track: SourceTrack = self.call("get_track", json!({ "source_id": source_id.trim() }))?;
        Ok(self.with_artwork_sizes(track))
    }

    fn find_artist(&self, name: &str) -> Result<ArtistSummary, SourceError> {
        let mut artist: ArtistSummary = self.call("find_artist", json!({ "name": name.trim() }))?;
        artist.artwork_url = self.large(artist.artwork_url);
        Ok(artist)
    }

    fn get_artist(&self, artist_id: &str) -> Result<ArtistPage, SourceError> {
        let mut page: ArtistPage = self.call("get_artist", json!({ "artist_id": artist_id.trim() }))?;
        page.artwork_url = self.large(page.artwork_url);
        page.popular = page.popular.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        page.appears_on = page.appears_on.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        for release in page.albums.iter_mut().chain(page.singles.iter_mut()) {
            release.artwork_url = self.large(release.artwork_url.take());
        }
        for artist in &mut page.related {
            artist.artwork_url = self.large(artist.artwork_url.take());
        }
        Ok(page)
    }

    fn search_all(&self, query: &str) -> Result<SearchAll, SourceError> {
        let mut found: SearchAll = self.call("search_all", json!({ "query": query }))?;
        found.songs = found.songs.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        for a in &mut found.artists {
            a.artwork_url = self.large(a.artwork_url.take());
        }
        for r in &mut found.albums {
            r.artwork_url = self.large(r.artwork_url.take());
        }
        for p in &mut found.playlists {
            p.artwork_url = self.large(p.artwork_url.take());
        }
        for c in &mut found.channels {
            c.artwork_url = self.large(c.artwork_url.take());
        }
        Ok(found)
    }

    fn get_playlist(&self, playlist_id: &str) -> Result<PlaylistPreview, SourceError> {
        let mut p: PlaylistPreview = self.call("get_playlist", json!({ "playlist_id": playlist_id.trim() }))?;
        p.artwork_url = self.large(p.artwork_url);
        p.tracks = p.tracks.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        Ok(p)
    }

    fn similar_tracks(&self, source_id: &str) -> Result<Vec<SourceTrack>, SourceError> {
        let tracks: Vec<SourceTrack> = self.call("similar_tracks", json!({ "source_id": source_id.trim() }))?;
        Ok(tracks.into_iter().map(|t| self.with_artwork_sizes(t)).collect())
    }

    fn discover(&self) -> Result<DiscoverFeed, SourceError> {
        let mut feed: DiscoverFeed = self.call("discover", json!({}))?;
        for release in &mut feed.new_releases {
            release.artwork_url = self.large(release.artwork_url.take());
        }
        feed.trending = feed.trending.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        feed.top_songs = feed.top_songs.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        Ok(feed)
    }

    fn start_playlist_read(&self, link: &str) -> Result<PlaylistReadStart, SourceError> {
        self.call("playlist_start", json!({ "link": link }))
    }

    fn playlist_read_status(&self, job_id: &str) -> Result<PlaylistRead, SourceError> {
        let mut read: PlaylistRead = self.call("playlist_status", json!({ "job_id": job_id }))?;
        read.artwork_url = self.large(read.artwork_url);
        read.tracks = read.tracks.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        Ok(read)
    }

    fn cancel_playlist_read(&self, job_id: &str) -> Result<(), SourceError> {
        let _: Value = self.call("playlist_cancel", json!({ "job_id": job_id }))?;
        Ok(())
    }

    fn get_album(&self, album_id: &str) -> Result<Album, SourceError> {
        let mut album: Album = self.call("get_album", json!({ "album_id": album_id.trim() }))?;
        album.artwork_url = self.large(album.artwork_url);
        album.tracks = album.tracks.into_iter().map(|t| self.with_artwork_sizes(t)).collect();
        Ok(album)
    }

    fn get_channel(&self, channel_id: &str, sort: &str) -> Result<ChannelPage, SourceError> {
        let mut page: ChannelPage = self.call("get_channel", json!({ "channel_id": channel_id.trim(), "sort": sort }))?;
        page.artwork_url = self.large(page.artwork_url);
        for upload in &mut page.uploads {
            upload.track = self.with_artwork_sizes(upload.track.clone());
        }
        Ok(page)
    }

    fn channel_uploads(&self, channel_id: &str, name: &str, token: &str) -> Result<ChannelUploads, SourceError> {
        let mut more: ChannelUploads = self.call("channel_uploads", json!({ "channel_id": channel_id.trim(), "name": name, "token": token }))?;
        for upload in &mut more.uploads {
            upload.track = self.with_artwork_sizes(upload.track.clone());
        }
        Ok(more)
    }

    fn open_stream(&self, source_id: &str, dest_dir: &Path, basename: &str) -> Result<AudioStream, SourceError> {
        let params = json!({ "source_id": source_id, "dest_dir": dest_dir, "basename": basename });
        call(&self.audio_service, "open_stream", params, STREAM_TIMEOUT)
    }

    fn warm_up(&self) {
        // Starting Python and loading ytmusicapi / yt-dlp takes a moment; do it in parallel
        // at launch instead of on the first search or the first song.
        std::thread::scope(|s| {
            for service in [&self.service, &self.audio_service] {
                s.spawn(move || {
                    let started = std::time::Instant::now();
                    match call::<Value>(service, "ping", json!({}), PING_TIMEOUT) {
                        Ok(_) => log::info!("music service ready in {:?}", started.elapsed()),
                        Err(e) => log::warn!("music service didn't start: {}", e.message),
                    }
                });
            }
        });
    }

    fn downloads(&self, action: &str, params: Value) -> Result<Value, SourceError> {
        let mut params = if params.is_object() { params } else { json!({}) };
        params["action"] = json!(action);
        call(&self.audio_service, "downloads", params, REQUEST_TIMEOUT)
    }

    fn updates(&self, action: &str) -> Result<Value, SourceError> {
        // On the audio service: that's where yt-dlp runs (on Android both share one Python).
        call(&self.audio_service, "updates", json!({ "action": action }), REQUEST_TIMEOUT)
    }

    fn set_audio_quality(&self, quality: &str) -> Result<(), SourceError> {
        // On the audio service: that's where songs are fetched.
        let _: Value = call(&self.audio_service, "audio_quality", json!({ "quality": quality }), REQUEST_TIMEOUT)?;
        Ok(())
    }

    fn skip_segments(&self, source_id: &str) -> Result<Vec<SkipSegment>, SourceError> {
        self.call("sponsor_segments", json!({ "source_id": source_id.trim() }))
    }

    fn browse(&self, kind: &str, params: Value) -> Result<Value, SourceError> {
        let method = match kind {
            "genres" => "browse_genres",
            "genre" => "browse_genre",
            "charts" => "browse_charts",
            "podcasts" => "browse_podcasts",
            "podcast" => "browse_podcast",
            "artists" => "browse_artists",
            "spotify" => "spotify_read",
            // A song's loudness (volume levelling): one quick request, not behind music info's rate limits.
            "loudness" => "song_loudness",
            "chapters" => "stream_chapters",
            _ => return Err(SourceError::new(ErrorCode::InvalidRequest, format!("unknown browse kind: {kind}"))),
        };
        let params = if params.is_object() { params } else { json!({}) };
        // Reading a Spotify playlist waits behind whatever the service is doing (at startup:
        // recommendations): the longer timeout, as it's something the person is waiting for.
        // A podcast category looks up several shows: the longer timeout too.
        let timeout = if kind == "spotify" || kind == "podcasts" { LINK_TIMEOUT } else { REQUEST_TIMEOUT };
        // Chapters are kept by the service that fetched the song.
        let service = if kind == "chapters" { &self.audio_service } else { &self.service };
        call(service, method, params, timeout)
    }

    fn metadata(&self, kind: &str, params: Value) -> Result<Value, SourceError> {
        let method = match kind {
            "artist" => "metadata_artist",
            "track" => "metadata_track",
            "similar_tracks" => "metadata_similar_tracks",
            _ => return Err(SourceError::new(ErrorCode::InvalidRequest, format!("unknown metadata kind: {kind}"))),
        };
        // A few MusicBrainz requests, a second apart, and Last.fm's: the longer timeout.
        call(self.metadata_service.as_ref().unwrap_or(&self.service), method, params, METADATA_TIMEOUT)
    }

    fn lyrics(&self, source_id: &str, language: Option<&str>) -> Result<Lyrics, SourceError> {
        // Subtitles need yt-dlp to read the video's page: give it the longer timeout.
        call(&self.service, "lyrics", json!({ "source_id": source_id.trim(), "language": language }), STREAM_TIMEOUT)
    }

    fn translate(&self, texts: &[String], target: &str) -> Result<Translation, SourceError> {
        // Long subtitles go in several requests: the longer timeout.
        call(&self.service, "translate", json!({ "texts": texts, "target": target }), STREAM_TIMEOUT)
    }

    fn open_video(&self, source_id: &str, work_dir: &Path) -> Result<VideoStream, SourceError> {
        // On the audio service: its local server passes the video through.
        call(&self.audio_service, "open_video", json!({ "source_id": source_id, "dest_dir": work_dir }), STREAM_TIMEOUT)
    }

    fn prefetch(&self, source_id: &str, dest_dir: &Path, basename: &str) -> Result<(), SourceError> {
        #[allow(unused_mut)]
        let mut params = json!({ "source_id": source_id, "dest_dir": dest_dir, "basename": basename });
        // Android: only the song's start (it may be skipped; mobile data); the rest comes when it plays.
        #[cfg(target_os = "android")]
        {
            params["max_seconds"] = json!(PREFETCH_SECONDS);
        }
        let result: Value = call(&self.audio_service, "prefetch", params, STREAM_TIMEOUT)?;
        log::info!("prefetch {source_id}: {}", result.get("status").and_then(Value::as_str).unwrap_or("?"));
        Ok(())
    }
}

fn call<T: DeserializeOwned>(service: &impl Service, method: &str, params: Value, timeout: Duration) -> Result<T, SourceError> {
    let value = service.request(method, params, timeout).map_err(into_source_error)?;
    serde_json::from_value(value)
        .map_err(|e| SourceError::new(ErrorCode::Source, format!("source service sent malformed data: {e}")))
}

/// Starting a service (Python + libraries) can take a few seconds on a slow disk.
const PING_TIMEOUT: Duration = Duration::from_secs(30);

/// Artwork sizes: list rows / player bar, and tiles / covers (sharp on 2x screens).
const SMALL_PX: u32 = 120;
const LARGE_PX: u32 = 544;

impl<S: Service> YouTubeSource<S> {
    /// The large version of an image (covers, artist photos).
    fn large(&self, url: Option<String>) -> Option<String> {
        url.map(|u| self.artwork_sizes(&u).large)
    }

    fn with_artwork_sizes(&self, mut track: SourceTrack) -> SourceTrack {
        if let Some(url) = track.artwork_url.take() {
            let sizes = self.artwork_sizes(&url);
            track.thumbnail_url = Some(sizes.small);
            track.artwork_url = Some(sizes.large);
        }
        track
    }
}

/// YouTube Music's image servers (lh3.googleusercontent.com, yt3.ggpht.com) take the size
/// at the end of the URL: `...=w120-h120-l90-rj` or `...=s120`. This asks for `px` instead.
/// Other URLs (e.g. i.ytimg.com video stills) are returned unchanged.
fn resize_image_url(url: &str, px: u32) -> String {
    let is_resizable_host = ["https://lh3.googleusercontent.com/", "https://yt3.ggpht.com/", "https://yt3.googleusercontent.com/"]
        .iter()
        .any(|host| url.starts_with(host));
    let Some((base, params)) = url.rsplit_once('=').filter(|_| is_resizable_host) else {
        return url.to_string();
    };
    let mut parts: Vec<String> = params.split('-').map(String::from).collect();
    let is_number = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let mut changed = false;
    for part in &mut parts {
        for prefix in ["w", "h", "s"] {
            if let Some(n) = part.strip_prefix(prefix) {
                if is_number(n) {
                    *part = format!("{prefix}{px}");
                    changed = true;
                }
            }
        }
    }
    if changed {
        format!("{base}={}", parts.join("-"))
    } else {
        url.to_string()
    }
}

fn into_source_error(error: SidecarError) -> SourceError {
    match error {
        SidecarError::Spawn(e) if e.kind() == std::io::ErrorKind::NotFound => SourceError::new(
            ErrorCode::Unavailable,
            "The music source isn't set up. Run `npm run setup:python` in the project folder.",
        ),
        SidecarError::Spawn(e) => SourceError::new(ErrorCode::Unavailable, format!("couldn't start the music source: {e}")),
        SidecarError::Exited => SourceError::new(ErrorCode::Source, "the music source stopped unexpectedly; try again"),
        SidecarError::Timeout => SourceError::new(ErrorCode::Timeout, "the music source took too long to respond"),
        SidecarError::Protocol(detail) => SourceError::new(ErrorCode::Source, detail),
        SidecarError::Remote { code, message } => {
            let code = match code.as_str() {
                "network" => ErrorCode::Network,
                "blocked" => ErrorCode::Blocked,
                "not_found" => ErrorCode::NotFound,
                "invalid_request" => ErrorCode::InvalidRequest,
                _ => ErrorCode::Source,
            };
            SourceError::new(code, message)
        }
    }
}

pub(crate) fn services_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("services")
}

/// Must match scripts/paths.mjs.
pub(crate) fn python_path() -> PathBuf {
    if let Some(custom) = std::env::var_os("TUNEWELL_PYTHON") {
        return PathBuf::from(custom);
    }
    let venv = services_dir().join(".venv");
    if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::sidecar::tests::fake_config;

    fn fake_source() -> YouTubeSource {
        YouTubeSource::new(fake_config())
    }

    #[test]
    fn search_returns_typed_tracks() {
        let results = fake_source().search("Radiohead").unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].title, "Karma Police");
        assert_eq!(results[0].artist.as_deref(), Some("Radiohead"));
        assert_eq!(results[0].duration_ms, Some(262_000));
        assert_eq!(results[1].album, None, "missing fields deserialize as None");
    }

    #[test]
    fn blank_query_never_starts_the_service() {
        // Program doesn't exist: any attempt to start it would be an error.
        let source = YouTubeSource::new(SidecarConfig { program: "/nope".into(), ..fake_config() });
        assert_eq!(source.search("   ").unwrap(), vec![]);
    }

    #[test]
    fn remote_error_codes_map_to_error_codes() {
        let source = fake_source();
        assert_eq!(source.get_track("missing0000").unwrap_err().code, ErrorCode::NotFound);
        assert_eq!(source.search("offline").unwrap_err().code, ErrorCode::Network);
        assert_eq!(source.search("weird").unwrap_err().code, ErrorCode::Source);
    }

    #[test]
    fn malformed_payload_is_a_source_error() {
        let err = fake_source().search("malformed").unwrap_err();
        assert_eq!(err.code, ErrorCode::Source);
        assert!(err.message.contains("malformed"), "{}", err.message);
    }

    #[test]
    fn missing_python_is_unavailable_with_setup_hint() {
        let source = YouTubeSource::new(SidecarConfig { program: "/nope/python".into(), ..fake_config() });
        let err = source.search("x").unwrap_err();
        assert_eq!(err.code, ErrorCode::Unavailable);
        assert!(err.message.contains("setup:python"));
    }

    #[test]
    fn open_stream_uses_its_own_process_and_maps_blocked() {
        let source = fake_source();
        let dir = std::env::temp_dir().join(format!("tunewell-yt-audio-{}", std::process::id()));
        let stream = source.open_stream("1uYWYWPc9HU", &dir, "youtube-1uYWYWPc9HU").unwrap();
        assert!(stream.url.starts_with("http://127.0.0.1:"));
        assert_eq!(stream.size_bytes, Some(4_035_012));

        let pid = |s: &Sidecar| s.request("pid", json!({}), Duration::from_secs(5)).unwrap();
        assert_ne!(pid(&source.service), pid(&source.audio_service), "streaming must not block search");

        let err = source.open_stream("blocked0000", &dir, "youtube-blocked0000").unwrap_err();
        assert_eq!(err.code, ErrorCode::Blocked);
        assert!(err.message.contains("not a bot"));
    }

    /// The Python adapter's real output (shared with the Python and UI tests).
    const SEARCH_CONTRACT: &str = include_str!("../../../contracts/search_result.json");
    const ARTIST_CONTRACT: &str = include_str!("../../../contracts/artist_page.json");
    const ALBUM_CONTRACT: &str = include_str!("../../../contracts/album.json");
    const PLAYLIST_CONTRACT: &str = include_str!("../../../contracts/youtube_playlist.json");
    const DISCOVER_CONTRACT: &str = include_str!("../../../contracts/discover.json");
    const SEARCH_ALL_CONTRACT: &str = include_str!("../../../contracts/search_all.json");
    const PREVIEW_CONTRACT: &str = include_str!("../../../contracts/playlist_preview.json");
    const CHANNEL_CONTRACT: &str = include_str!("../../../contracts/channel_page.json");
    const LYRICS_CONTRACT: &str = include_str!("../../../contracts/lyrics.json");
    const TRANSLATION_CONTRACT: &str = include_str!("../../../contracts/translation.json");

    #[test]
    fn reads_the_python_translation_contract() {
        let t: Translation = serde_json::from_str(TRANSLATION_CONTRACT).expect("Rust must read the translation Python writes");
        assert_eq!(t.lines, vec!["I'm tired".to_string(), String::new(), "Come back".to_string()]);
        assert_eq!(t.language.as_deref(), Some("de"));
    }

    #[test]
    fn reads_the_python_lyrics_contract() {
        let lyrics: Lyrics = serde_json::from_str(LYRICS_CONTRACT).expect("Rust must read the lyrics Python writes");
        assert_eq!((lyrics.kind.as_str(), lyrics.synced, lyrics.lines.len(), lyrics.languages.len()), ("subtitles", true, 3, 3));
        assert_eq!((lyrics.lines[0].start_ms, lyrics.lines[0].text.as_str()), (Some(1120), "Hey wake up!"));
        let rust = serde_json::to_value(&lyrics).unwrap();
        let python: Value = serde_json::from_str(LYRICS_CONTRACT).unwrap();
        for key in python.as_object().unwrap().keys() {
            assert!(rust.get(key).is_some(), "Rust drops {key}");
        }
    }

    #[test]
    fn reads_the_python_channel_contract() {
        let page: ChannelPage = serde_json::from_str(CHANNEL_CONTRACT).expect("Rust must read the channel page Python writes");
        assert_eq!((page.name.as_str(), page.subscribers, page.uploads.len()), ("Kurzgesagt – In a Nutshell", Some(25_700_000), 2));
        assert_eq!((page.uploads[0].track.source_id.as_str(), page.uploads[0].published_at), ("_y9JuojAIg0", Some(1_791_504_000_000)));
        let rust = serde_json::to_value(&page).unwrap();
        let python: Value = serde_json::from_str(CHANNEL_CONTRACT).unwrap();
        for key in python["uploads"][0].as_object().unwrap().keys() {
            assert!(rust["uploads"][0].get(key).is_some(), "Rust drops uploads[].{key}");
        }
    }

    #[test]
    fn reads_the_python_search_all_and_playlist_preview_contracts() {
        let found: SearchAll = serde_json::from_str(SEARCH_ALL_CONTRACT).expect("Rust must read search results Python writes");
        assert_eq!((found.songs.len(), found.artists.len(), found.albums.len(), found.playlists.len()), (1, 1, 1, 1));
        assert_eq!((found.playlists[0].title.as_str(), found.playlists[0].track_count), ("Hip Hop Classics", Some(120)));
        let preview: PlaylistPreview = serde_json::from_str(PREVIEW_CONTRACT).expect("Rust must read the playlist Python writes");
        assert_eq!((preview.tracks.len(), preview.truncated), (1, true));
        for (contract, rust) in [(SEARCH_ALL_CONTRACT, serde_json::to_value(&found).unwrap()), (PREVIEW_CONTRACT, serde_json::to_value(&preview).unwrap())] {
            let python: Value = serde_json::from_str(contract).unwrap();
            for key in python.as_object().unwrap().keys() {
                assert!(rust.get(key).is_some(), "Rust drops {key}");
            }
        }
    }

    #[test]
    fn reads_the_python_discover_contract() {
        let feed: DiscoverFeed = serde_json::from_str(DISCOVER_CONTRACT).expect("Rust must read the feed Python writes");
        assert_eq!((feed.new_releases.len(), feed.trending.len(), feed.top_songs.len()), (2, 1, 1));
        assert_eq!(feed.new_releases[0].artist_refs[0].name, "Radiohead");
        let rust = serde_json::to_value(&feed).unwrap();
        let python: Value = serde_json::from_str(DISCOVER_CONTRACT).unwrap();
        for key in python.as_object().unwrap().keys() {
            assert!(rust.get(key).is_some(), "Rust drops {key}");
        }
        assert!(rust["newReleases"][0].get("artistRefs").is_some());
    }

    #[test]
    fn reads_the_python_playlist_contract() {
        let read: PlaylistRead = serde_json::from_str(PLAYLIST_CONTRACT).expect("Rust must read the playlist status Python writes");
        assert_eq!((read.state.as_str(), read.title.as_deref(), read.tracks.len()), ("done", Some("Road trip"), 2));
        assert_eq!((read.skipped[0].position, read.skipped[0].reason.as_str()), (2, "private"));
        let rust = serde_json::to_value(&read).unwrap();
        let python: Value = serde_json::from_str(PLAYLIST_CONTRACT).unwrap();
        for key in python.as_object().unwrap().keys() {
            assert!(rust.get(key).is_some(), "Rust drops {key}");
        }
    }

    #[test]
    fn reads_the_python_artist_and_album_contracts() {
        let page: ArtistPage = serde_json::from_str(ARTIST_CONTRACT).expect("Rust must read the artist page Python writes");
        assert_eq!((page.name.as_str(), page.popular.len(), page.albums.len(), page.singles.len()), ("Radiohead", 2, 1, 1));
        assert_eq!(page.appears_on[0].artist_refs[1].name, "Radiohead", "credited second");
        assert_eq!(page.related[0].name, "Thom Yorke");
        let album: Album = serde_json::from_str(ALBUM_CONTRACT).expect("Rust must read the album Python writes");
        assert_eq!((album.title.as_str(), album.tracks.len()), ("OK Computer", 1));
        // Everything Python sends reaches the UI under the same names.
        for (contract, rust) in [(ARTIST_CONTRACT, serde_json::to_value(&page).unwrap()), (ALBUM_CONTRACT, serde_json::to_value(&album).unwrap())] {
            let python: Value = serde_json::from_str(contract).unwrap();
            for key in python.as_object().unwrap().keys() {
                assert!(rust.get(key).is_some(), "Rust drops {key}");
            }
        }
    }

    #[test]
    fn reads_the_python_search_contract() {
        let results: Vec<SearchResult> = serde_json::from_str(SEARCH_CONTRACT).expect("Rust must read what Python writes");
        let t = &results[0];
        assert_eq!((t.source.as_str(), t.source_id.as_str(), t.title.as_str()), ("youtube", "1uYWYWPc9HU", "Karma Police"));
        assert_eq!((t.artist.as_deref(), t.album.as_deref(), t.duration_ms), (Some("Radiohead"), Some("OK Computer"), Some(262_000)));
        assert!(t.artwork_url.is_some() && t.source_url.is_some());
        assert_eq!(t.thumbnail_url, None, "Python doesn't send it; the Rust source adds it");
        // ...and what Rust sends on to the UI uses the same names, plus thumbnailUrl.
        let to_ui = serde_json::to_value(t).unwrap();
        let from_python: serde_json::Value = serde_json::from_str::<serde_json::Value>(SEARCH_CONTRACT).unwrap()[0].clone();
        for key in from_python.as_object().unwrap().keys() {
            assert!(to_ui.get(key).is_some(), "Rust drops {key}");
        }
        assert!(to_ui.get("thumbnailUrl").is_some());
    }

    /// Talks to the real Python service (not the scripted fake), using only requests that
    /// need no internet: proves the method names and error codes really match.
    #[test]
    fn the_real_python_service_answers_every_method_rust_uses() {
        if !python_path().exists() {
            eprintln!("skipped: no services/.venv (run `npm run setup:python`)");
            return;
        }
        let source = YouTubeSource::from_environment();
        source.warm_up();
        assert!(source.service.is_running() && source.audio_service.is_running(), "ping");

        // A finished file in the cache: open_stream and prefetch then succeed with no internet,
        // so they prove the methods exist (an unknown method fails with the same code as bad input).
        let dir = std::env::temp_dir().join(format!("tunewell-contract-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (id, name) = ("1uYWYWPc9HU", "Karma Police - Radiohead [youtube-1uYWYWPc9HU]");
        std::fs::write(dir.join(format!("{name}.webm")), b"audio").unwrap();

        let stream = source.open_stream(id, &dir, name).expect("open_stream exists");
        assert!(stream.cached && stream.url.starts_with("http://127.0.0.1:"));
        let prefetched: Value = call(&source.audio_service, "prefetch", json!({ "source_id": id, "dest_dir": dir, "basename": name }), Duration::from_secs(10))
            .expect("prefetch exists");
        assert_eq!(prefetched["status"], "cached");

        // get_track always needs the internet: check it's the validation that refuses, not a missing method.
        // Artist pages: also refused by validation (proving the methods exist), offline.
        for refused in [
            source.get_artist("not-an-id").map(|_| ()).unwrap_err(),
            source.get_album("not-an-id").map(|_| ()).unwrap_err(),
            source.find_artist("   ").map(|_| ()).unwrap_err(),
        ] {
            assert_eq!(refused.code, ErrorCode::InvalidRequest);
            assert!(!refused.message.contains("unknown method"), "{}", refused.message);
        }

        // Search everything and playlist previews: refused by validation (the methods exist).
        for refused in [
            source.search_all("   ").map(|_| ()).unwrap_err(),
            source.get_playlist("bad").map(|_| ()).unwrap_err(),
        ] {
            assert_eq!(refused.code, ErrorCode::InvalidRequest);
            assert!(!refused.message.contains("unknown method"), "{}", refused.message);
        }

        // Discovery: similar songs need a valid id (refused by validation, so the method exists).
        let refused = source.similar_tracks("not-an-id").unwrap_err();
        assert_eq!(refused.code, ErrorCode::InvalidRequest);
        assert!(!refused.message.contains("unknown method"), "{}", refused.message);

        // Playlist reads: an invalid link is refused by validation (the method exists).
        let refused = source.start_playlist_read("not a link").unwrap_err();
        assert_eq!(refused.code, ErrorCode::InvalidRequest);
        assert!(refused.message.contains("isn't a YouTube playlist"), "{}", refused.message);
        let unknown_job = source.playlist_read_status("nope").unwrap_err();
        assert!(unknown_job.message.contains("unknown playlist job"), "{}", unknown_job.message);

        let refused = source.get_track("not-an-id").unwrap_err();
        assert_eq!(refused.code, ErrorCode::InvalidRequest);
        assert!(refused.message.contains("valid"), "rejected by validation, not as unknown: {}", refused.message);
        assert_eq!(source.search("   ").unwrap().len(), 0, "blank search never reaches YouTube");

        let unknown = call::<Value>(&source.audio_service, "no_such_method", json!({}), Duration::from_secs(10)).unwrap_err();
        assert_eq!(unknown.code, ErrorCode::InvalidRequest);
        assert!(unknown.message.contains("unknown method"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn warm_up_starts_both_services_before_they_are_needed() {
        let source = fake_source();
        assert!(!source.service.is_running() && !source.audio_service.is_running(), "lazy until asked");
        source.warm_up();
        assert!(source.service.is_running(), "search service started");
        assert!(source.audio_service.is_running(), "audio service started");
    }

    #[test]
    fn artwork_urls_are_resized_on_youtube_image_servers_only() {
        let lh3 = "https://lh3.googleusercontent.com/abcDEF_123-xyz=w120-h120-l90-rj";
        assert_eq!(resize_image_url(lh3, 544), "https://lh3.googleusercontent.com/abcDEF_123-xyz=w544-h544-l90-rj");
        assert_eq!(resize_image_url("https://yt3.ggpht.com/abc=s88-c-k-c0x00ffffff-no-rj", 544), "https://yt3.ggpht.com/abc=s544-c-k-c0x00ffffff-no-rj");
        assert_eq!(resize_image_url("https://lh3.googleusercontent.com/abc=w60-h60-p-l90-rj", 120), "https://lh3.googleusercontent.com/abc=w120-h120-p-l90-rj");
        for unchanged in [
            "https://i.ytimg.com/vi/abc/hqdefault.jpg",
            "https://lh3.googleusercontent.com/no-size-here",
            "https://lh3.googleusercontent.com/abc=rj",
            "https://evil.example/lh3.googleusercontent.com/x=w1-h1",
            "",
        ] {
            assert_eq!(resize_image_url(unchanged, 544), unchanged, "{unchanged}");
        }
    }

    #[test]
    fn results_come_with_both_artwork_sizes() {
        let source = fake_source();
        assert_eq!(source.display_name(), "YouTube Music");
        let first = &source.search("Radiohead").unwrap()[0];
        // The fake returns a non-resizable URL: both sizes are that URL.
        assert_eq!(first.artwork_url.as_deref(), Some("https://i.example/a.jpg"));
        assert_eq!(first.thumbnail_url.as_deref(), Some("https://i.example/a.jpg"));
        let sizes = source.artwork_sizes("https://lh3.googleusercontent.com/x=w120-h120-l90-rj");
        assert!(sizes.small.contains("=w120-h120") && sizes.large.contains("=w544-h544"));
    }

    #[test]
    fn errors_serialize_for_the_ui() {
        let err = SourceError::new(ErrorCode::NotFound, "gone");
        assert_eq!(serde_json::to_value(&err).unwrap(), json!({ "code": "not_found", "message": "gone" }));
    }

    /// Real YouTube, real Python service. Needs internet: `npm run test:live`.
    #[test]
    #[ignore]
    fn live_youtube_search_and_lookup() {
        let source = YouTubeSource::from_environment();
        let started = std::time::Instant::now();
        let results = source.search("Radiohead").expect("live search failed");
        println!("search: {} results in {:?}", results.len(), started.elapsed());
        // A pasted link finds exactly that video.
        let linked = source.search("https://youtu.be/1uYWYWPc9HU?si=test").expect("link search failed");
        assert_eq!(linked.iter().map(|t| t.source_id.as_str()).collect::<Vec<_>>(), ["1uYWYWPc9HU"]);
        println!("link: {:?}", linked[0].title);
        if let Some(first) = results.first() {
            println!("artwork (large): {:?}", first.artwork_url);
            println!("artwork (small): {:?}", first.thumbnail_url);
            if first.artwork_url.as_deref().is_some_and(|u| u.contains("googleusercontent.com")) {
                assert!(first.artwork_url.as_deref().unwrap().contains("=w544-h544"), "large artwork should be 544 px");
                assert!(first.thumbnail_url.as_deref().unwrap().contains("=w120-h120"), "small artwork should be 120 px");
            }
        }
        for t in results.iter().take(10) {
            let secs = t.duration_ms.unwrap_or(0) / 1000;
            println!(
                "  {:<40} {:<22} {:>2}:{:02}  {}",
                t.title, t.artist.as_deref().unwrap_or("-"), secs / 60, secs % 60, t.source_id
            );
        }
        assert!(!results.is_empty(), "expected results for Radiohead");
        assert!(results.iter().all(|t| t.source == "youtube" && t.source_id.len() == 11));

        let started = std::time::Instant::now();
        let first = source.get_track(&results[0].source_id).expect("live lookup failed");
        println!(
            "get_track: {:?} by {:?}, album {:?}, {:?} ms, in {:?}",
            first.title, first.artist, first.album, first.duration_ms, started.elapsed()
        );
        assert_eq!(first.source_id, results[0].source_id);
        assert_eq!(first.title, results[0].title);

        // Not asserted: records how YouTube answers for an id that doesn't exist,
        // to inform deleted-track handling later.
        println!("nonexistent id -> {:?}", source.get_track("zzzzzzzzzz0"));

        let dir = std::env::temp_dir().join("tunewell-live-audio");
        let _ = std::fs::remove_dir_all(&dir);
        let basename = format!("youtube-{}", first.source_id);
        let started = std::time::Instant::now();
        let stream = source.open_stream(&first.source_id, &dir, &basename).expect("live open_stream failed");
        let opened = started.elapsed();
        let (first_bytes, total, bytes) = read_http(&stream.url);
        println!(
            "open_stream: ready in {opened:?}; first audio after {:?} more; all {} KB after {total:?}",
            first_bytes,
            bytes / 1024
        );
        assert!(bytes > 100_000, "expected a real audio stream");
        assert_eq!(Some(bytes), stream.size_bytes, "stream length matches the announced size");
        println!(
            "nonexistent id audio -> {:?}",
            source.open_stream("zzzzzzzzzz0", &dir, "youtube-zzzzzzzzzz0").err()
        );
    }

    /// Minimal HTTP/1.0 GET over std (test only): (time to first body bytes, total time, body length).
    fn read_http(url: &str) -> (Duration, Duration, u64) {
        use std::io::{Read, Write};
        let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
        let started = std::time::Instant::now();
        let mut conn = std::net::TcpStream::connect(host).unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
        write!(conn, "GET /{path} HTTP/1.0\r\nHost: {host}\r\n\r\n").unwrap();

        let mut buf = vec![0u8; 64 * 1024];
        let mut header = Vec::new();
        let mut header_done = false;
        let (mut body, mut first) = (0u64, None);
        loop {
            let n = conn.read(&mut buf).unwrap();
            if n == 0 {
                break;
            }
            let mut chunk = &buf[..n];
            if !header_done {
                header.extend_from_slice(chunk);
                let Some(end) = header.windows(4).position(|w| w == b"\r\n\r\n") else { continue };
                header_done = true;
                let body_part = header.len() - (end + 4);
                chunk = &buf[n - body_part..n];
            }
            if !chunk.is_empty() {
                first.get_or_insert_with(|| started.elapsed());
                body += chunk.len() as u64;
            }
        }
        (first.unwrap_or_default(), started.elapsed(), body)
    }
}
