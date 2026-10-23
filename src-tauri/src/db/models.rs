//! Plain data types returned by the repositories. Source-agnostic by design:
//! `source` + `source_id` is the only link to a provider such as YouTube.

use serde::Serialize;

/// Input for creating or refreshing a track. Artist and album are given by
/// name; the repository finds or creates the matching rows.
#[derive(Debug, Clone, Default)]
pub struct NewTrack {
    pub source: String,
    pub source_id: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
    pub artwork_url: Option<String>,
    pub thumbnail_url: Option<String>,
    pub source_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: i64,
    pub source: String,
    pub source_id: String,
    pub title: String,
    pub artist_id: Option<i64>,
    pub artist_name: Option<String>,
    pub album_id: Option<i64>,
    pub album_title: Option<String>,
    pub duration_ms: Option<i64>,
    /// Large artwork.
    pub artwork_url: Option<String>,
    /// Small artwork.
    pub thumbnail_url: Option<String>,
    pub source_url: Option<String>,
    pub created_at: i64,
    pub last_played_at: Option<i64>,
    pub play_count: i64,
    /// When the track was (last) added to the library; None if removed or never added.
    pub library_added_at: Option<i64>,
}

/// A favorite: the track plus when it was favorited.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteTrack {
    #[serde(flatten)]
    pub track: Track,
    pub favorited_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// Last played from its page (None: never).
    pub last_played_at: Option<i64>,
    /// Where it was imported from (e.g. "spotify"), with the source's id for it; None if made here.
    pub origin_source: Option<String>,
    pub origin_id: Option<String>,
    pub imported_at: Option<i64>,
    /// Its own cover (imported playlists); None: a mosaic of its songs' artwork.
    pub cover_url: Option<String>,
    pub description: Option<String>,
    pub track_count: i64,
    /// Entries that repeat a song already earlier in the playlist.
    pub duplicates: i64,
}

/// One row of a playlist. `entry_id` identifies the row, so duplicates of the same track are distinct.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistEntry {
    pub entry_id: i64,
    pub position: i64,
    pub added_at: i64,
    /// The source's id for the song this entry was imported from (None if added here).
    pub origin_id: Option<String>,
    pub track: Track,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: i64,
    pub started_at: i64,
    pub completed_at: Option<i64>,
    pub duration_played_ms: i64,
    pub track: Track,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CacheEntry {
    pub track_id: i64,
    pub file_path: String,
    pub size_bytes: i64,
    pub format: Option<String>,
    pub created_at: i64,
    pub last_accessed_at: i64,
}
