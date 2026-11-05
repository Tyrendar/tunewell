//! Music sources. The app talks to [`MusicSource`] only; provider-specific
//! code lives behind it (for YouTube: [`youtube`] + the Python service).

mod sidecar;
#[cfg(target_os = "android")]
pub mod android;
pub mod youtube;

use serde::{Deserialize, Serialize};
use std::path::Path;

pub use sidecar::{Service, Sidecar, SidecarConfig, SidecarError};

/// Track metadata as reported by a source, before it is saved to the library.
/// Field-for-field compatible with `db::models::NewTrack`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceTrack {
    pub source: String,
    pub source_id: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
    /// Large artwork (covers, tiles).
    pub artwork_url: Option<String>,
    /// Small artwork (list rows). Filled in by the source; absent from older data.
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    /// The credited artists, each with the source's id when known (for artist pages).
    /// Songs saved before this existed have none: their artists are found by name.
    #[serde(default)]
    pub artist_refs: Vec<ArtistRef>,
    pub source_url: Option<String>,
}

/// An artist as credited on a song, with the source's id for them when known.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistRef {
    pub name: String,
    pub id: Option<String>,
}

/// An artist found by name, or listed as similar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSummary {
    pub id: String,
    pub name: String,
    pub artwork_url: Option<String>,
}

/// An album, single or EP as listed on an artist page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub id: String,
    pub title: String,
    /// "Album", "Single", "EP", ... as the source names it.
    pub kind: Option<String>,
    pub year: Option<String>,
    pub artwork_url: Option<String>,
    /// Its artists (on discovery feeds; empty on an artist's own page).
    #[serde(default)]
    pub artist_refs: Vec<ArtistRef>,
}

/// A public playlist found by search.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistResult {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub track_count: Option<u32>,
    pub artwork_url: Option<String>,
}

/// Everything a search found, by kind.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchAll {
    pub songs: Vec<SourceTrack>,
    pub artists: Vec<ArtistSummary>,
    pub albums: Vec<Release>,
    pub playlists: Vec<PlaylistResult>,
    /// YouTube channels of any kind (podcasts, audiobooks, video essays, ...).
    #[serde(default)]
    pub channels: Vec<ChannelSummary>,
}

/// A channel (not necessarily a music artist).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelSummary {
    pub id: String,
    pub name: String,
    pub artwork_url: Option<String>,
    pub subscribers: Option<u64>,
    pub description: Option<String>,
}

/// A channel with the first page of its uploads (newest, oldest or most popular first).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPage {
    pub id: String,
    pub name: String,
    pub artwork_url: Option<String>,
    pub subscribers: Option<u64>,
    pub description: Option<String>,
    pub uploads: Vec<ChannelUpload>,
    /// The order of `uploads`: "newest", "oldest" or "popular".
    #[serde(default)]
    pub sort: Option<String>,
    /// Token for the next page of uploads; none at the end.
    #[serde(default)]
    pub more: Option<String>,
}

/// The next page of a channel's uploads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelUploads {
    pub uploads: Vec<ChannelUpload>,
    pub more: Option<String>,
}

/// One upload: a playable track, and when it was published (approximate; None if unknown).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelUpload {
    #[serde(flatten)]
    pub track: SourceTrack,
    pub published_at: Option<i64>,
}

/// A public playlist with (some of) its songs, for browsing without importing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistPreview {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    pub track_count: Option<u32>,
    pub tracks: Vec<SourceTrack>,
    /// It has more songs than the preview holds (importing reads them all).
    pub truncated: bool,
}

/// What's new and popular on the source (for discovery).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverFeed {
    pub new_releases: Vec<Release>,
    pub trending: Vec<SourceTrack>,
    pub top_songs: Vec<SourceTrack>,
}

/// An artist's page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistPage {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    pub popular: Vec<SourceTrack>,
    pub albums: Vec<Release>,
    pub singles: Vec<Release>,
    /// Songs the artist is credited on without being the main artist.
    pub appears_on: Vec<SourceTrack>,
    pub related: Vec<ArtistSummary>,
}

/// An album (or single/EP) with its playable tracks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub title: String,
    pub kind: Option<String>,
    pub year: Option<String>,
    pub artist_refs: Vec<ArtistRef>,
    pub artwork_url: Option<String>,
    pub tracks: Vec<SourceTrack>,
}

/// A playlist read started on the source (it runs in the background).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistReadStart {
    pub job_id: String,
    pub playlist_id: String,
}

/// An entry of a source playlist that couldn't be imported, and why.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedItem {
    /// 1-based position in the playlist.
    pub position: u32,
    pub title: String,
    pub reason: String,
}

/// How a playlist read is going; when `state` is "done", the playlist's songs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistRead {
    /// "running", "done", "failed" or "cancelled".
    pub state: String,
    pub playlist_id: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    /// How many entries the playlist has, if known.
    pub total: Option<u32>,
    /// Entries read so far.
    pub fetched: u32,
    pub tracks: Vec<SourceTrack>,
    pub skipped: Vec<SkippedItem>,
    /// Stopped at the import limit.
    pub truncated: bool,
    pub error: Option<SourceError>,
}

/// One image in two sizes, as a source provides it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtworkUrls {
    /// About 120 px: list rows, the player bar.
    pub small: String,
    /// About 544 px: tiles, covers, song info.
    pub large: String,
}

/// A playable stream of a track's audio.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStream {
    /// URL the player loads (a local server that plays while downloading).
    pub url: String,
    pub size_bytes: Option<u64>,
    /// True if served from an already downloaded file.
    pub cached: bool,
}

/// A part of a video marked as skippable (SponsorBlock): sponsor reads, self-promotion, ...
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipSegment {
    /// Seconds from the start.
    pub start: f64,
    pub end: f64,
    pub category: String,
    /// Length of the video the segment was marked on (another upload of the song can differ).
    pub video_duration: Option<f64>,
}

/// Words to read along: a song's lyrics, or a video's subtitles / automatic captions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    /// "lyrics", "subtitles" (written by people) or "captions" (YouTube's automatic ones).
    pub kind: String,
    /// Each line has its time.
    pub synced: bool,
    pub lines: Vec<LyricLine>,
    /// Where they come from ("Musixmatch") or the subtitles' name ("English").
    pub source: Option<String>,
    /// The subtitles' language code; none for lyrics.
    pub language: Option<String>,
    /// Subtitle languages there are to pick from.
    #[serde(default)]
    pub languages: Vec<SubtitleLanguage>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    /// Milliseconds from the start; none for lyrics without timing.
    pub start_ms: Option<u64>,
    pub end_ms: Option<u64>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleLanguage {
    pub code: String,
    pub name: String,
    /// YouTube's automatic captions.
    pub auto: bool,
}

/// Lines translated one by one (each keeps its place, and so its time).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Translation {
    /// One per line asked for, in order (blank lines stay blank).
    pub lines: Vec<String>,
    /// The language most lines were in; none when there was nothing to translate.
    pub language: Option<String>,
}

/// A track's video, shown muted alongside the audio (nothing is downloaded).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoStream {
    /// URL the video element loads (the local server, passing the video through).
    pub url: String,
    pub mime: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

impl From<&SourceTrack> for crate::db::models::NewTrack {
    fn from(t: &SourceTrack) -> Self {
        Self {
            source: t.source.clone(),
            source_id: t.source_id.clone(),
            title: t.title.clone(),
            artist: t.artist.clone(),
            album: t.album.clone(),
            duration_ms: t.duration_ms,
            artwork_url: t.artwork_url.clone(),
            thumbnail_url: t.thumbnail_url.clone(),
            source_url: t.source_url.clone(),
        }
    }
}

/// Search results are source tracks; kept as a separate name to match the UI's vocabulary.
pub type SearchResult = SourceTrack;

/// What went wrong, in terms the UI can act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// The source can't run at all (e.g. Python environment missing).
    Unavailable,
    /// The provider couldn't be reached.
    Network,
    /// The provider refused service (bot check, sign-in, rate limit). Says nothing about the track.
    Blocked,
    /// The provider took too long.
    Timeout,
    /// The track doesn't exist or can't be played.
    NotFound,
    /// The request itself was bad (e.g. malformed id).
    InvalidRequest,
    /// Anything else: provider changed, unexpected data, bugs.
    Source,
    /// Skipped because a newer search was requested meanwhile. Not a failure; the UI ignores it.
    Superseded,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceError {
    pub code: ErrorCode,
    pub message: String,
}

impl SourceError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for SourceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for SourceError {}

/// A provider of music. Implementations are blocking; Tauri commands run them
/// on a worker thread so the UI never waits on the network.
pub trait MusicSource: Send + Sync {
    /// Stable identifier, stored in `tracks.source` (e.g. "youtube").
    fn id(&self) -> &'static str;

    /// Name to show people (e.g. "YouTube Music").
    fn display_name(&self) -> &'static str;

    /// Finds an artist by name (for songs that don't carry an artist id).
    fn find_artist(&self, _name: &str) -> Result<ArtistSummary, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no artist pages"))
    }

    /// An artist's page by the source's artist id.
    fn get_artist(&self, _artist_id: &str) -> Result<ArtistPage, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no artist pages"))
    }

    /// An album (or single/EP) with its tracks, by the source's album id.
    fn get_album(&self, _album_id: &str) -> Result<Album, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no albums"))
    }

    /// A channel's page with the first of its uploads in `sort` order ("newest", "oldest",
    /// "popular"), by the source's channel id.
    fn get_channel(&self, _channel_id: &str, _sort: &str) -> Result<ChannelPage, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no channels"))
    }

    /// More of a channel's uploads: `token` is the page before's `more`.
    fn channel_uploads(&self, _channel_id: &str, _name: &str, _token: &str) -> Result<ChannelUploads, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no channels"))
    }

    /// Songs, artists, albums and playlists for a search. Sources with songs only return just those.
    fn search_all(&self, query: &str) -> Result<SearchAll, SourceError> {
        Ok(SearchAll { songs: self.search(query)?, ..SearchAll::default() })
    }

    /// A public playlist's songs, for browsing without importing.
    fn get_playlist(&self, _playlist_id: &str) -> Result<PlaylistPreview, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no public playlists"))
    }

    /// Songs like this one (e.g. a song radio), not including it.
    fn similar_tracks(&self, _source_id: &str) -> Result<Vec<SourceTrack>, SourceError> {
        Ok(Vec::new())
    }

    /// What's new and popular, for discovery.
    fn discover(&self) -> Result<DiscoverFeed, SourceError> {
        Ok(DiscoverFeed::default())
    }

    /// Starts reading a public playlist of this source (by link), in the background.
    fn start_playlist_read(&self, _link: &str) -> Result<PlaylistReadStart, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no public playlists"))
    }

    fn playlist_read_status(&self, _job_id: &str) -> Result<PlaylistRead, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no public playlists"))
    }

    fn cancel_playlist_read(&self, _job_id: &str) -> Result<(), SourceError> {
        Ok(())
    }

    /// Starts the source's background services now, so the first search or song doesn't
    /// wait for them. Best-effort; the default does nothing.
    fn warm_up(&self) {}

    /// Downloading songs for offline listening in the background, one at a time and only
    /// while playback isn't using the network: `action` "add" (with `params`
    /// `{dest_dir, items: [{source_id, basename}]}`), "status" or "cancel". Answers
    /// `{pending, done, failed}`; the default can't download ahead.
    fn downloads(&self, _action: &str, _params: serde_json::Value) -> Result<serde_json::Value, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source can't download songs ahead"))
    }

    /// Updating the source's downloader without a new app version (the Android app):
    /// `action` is "status", "check", "auto" (check if not done today) or "revert".
    /// Answers the update status; the default has no updater.
    fn updates(&self, _action: &str) -> Result<serde_json::Value, SourceError> {
        Ok(serde_json::json!({ "supported": false }))
    }

    /// The quality songs are played (and fetched ahead) in from now on: "high", "normal" or
    /// "low" (Android: per network). Sources with one quality ignore it.
    fn set_audio_quality(&self, _quality: &str) -> Result<(), SourceError> {
        Ok(())
    }

    /// Parts of the track to skip (sponsor reads and the like). None by default.
    fn skip_segments(&self, _source_id: &str) -> Result<Vec<SkipSegment>, SourceError> {
        Ok(Vec::new())
    }

    /// Browsing without a search: `kind` "genres", "genre" (params: genre_id), "charts"
    /// (country), "podcasts" (topic), "podcast" (show_id), "artists" (names), "spotify" (link: a
    /// Spotify playlist or album to import), "loudness" (source_id: how loud a song is) or
    /// "chapters" (source_id: a song's chapters, once it has been fetched).
    /// Not available by default.
    fn browse(&self, _kind: &str, _params: serde_json::Value) -> Result<serde_json::Value, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source can't be browsed"))
    }

    /// Music metadata (genres, tags, similar artists, release year) from MusicBrainz and
    /// Last.fm: `kind` "artist" (params: name) or "track" (artist, title); `lastfm_key` in
    /// the params, when the person has one. Not available by default.
    fn metadata(&self, _kind: &str, _params: serde_json::Value) -> Result<serde_json::Value, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no metadata lookup"))
    }

    /// Lyrics, or the video's subtitles when there are none (`language`: those subtitles).
    fn lyrics(&self, _source_id: &str, _language: Option<&str>) -> Result<Lyrics, SourceError> {
        Err(SourceError::new(ErrorCode::NotFound, "this music source has no lyrics"))
    }

    /// Lines (of lyrics or subtitles) translated into `target`, one by one.
    fn translate(&self, _texts: &[String], _target: &str) -> Result<Translation, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source can't translate"))
    }

    /// The track's video, to show alongside its audio. `work_dir` holds the source's own files.
    fn open_video(&self, _source_id: &str, _work_dir: &Path) -> Result<VideoStream, SourceError> {
        Err(SourceError::new(ErrorCode::Unavailable, "this music source has no videos"))
    }

    /// Downloads a song that will probably play next into `dest_dir` (named `basename`),
    /// without disturbing playback. Best-effort; the default does nothing.
    fn prefetch(&self, _source_id: &str, _dest_dir: &Path, _basename: &str) -> Result<(), SourceError> {
        Ok(())
    }

    /// Small and large versions of one of this source's artwork URLs.
    /// Sources whose images can't be resized return the same URL for both.
    fn artwork_sizes(&self, url: &str) -> ArtworkUrls {
        ArtworkUrls { small: url.to_string(), large: url.to_string() }
    }

    /// Songs matching `query`. A blank query returns no results without contacting the provider.
    fn search(&self, query: &str) -> Result<Vec<SearchResult>, SourceError>;

    /// Current metadata for one track by its source-specific id.
    fn get_track(&self, source_id: &str) -> Result<SourceTrack, SourceError>;

    /// Makes the track playable: returns a stream URL quickly, while the audio
    /// downloads into `dest_dir` as `<basename>.<ext>` (reused if already there).
    fn open_stream(&self, source_id: &str, dest_dir: &Path, basename: &str) -> Result<AudioStream, SourceError>;
}
