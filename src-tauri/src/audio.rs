//! Making a track playable: ask the source for a stream and check what it hands back.
//!
//! The source downloads into the cache folder, naming the file after the song
//! (`<Title> - <Artist> [<source>-<id>].<ext>`), and serves the audio while it
//! downloads (a finished file is served directly).

use crate::cache;
use crate::source::{ErrorCode, MusicSource, SourceError, SourceTrack, VideoStream};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedAudio {
    /// What the player loads.
    pub url: String,
    /// True if the audio was already downloaded (no network needed).
    pub cached: bool,
}

pub fn prepare(source: &dyn MusicSource, dir: &Path, track: &SourceTrack) -> Result<PreparedAudio, SourceError> {
    let source_id = track.source_id.trim();
    if source_id.is_empty()
        || source_id.len() > 64
        || !source_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        // Ids become file names: refuse anything that could escape the folder.
        return Err(SourceError::new(ErrorCode::InvalidRequest, "invalid track id"));
    }
    std::fs::create_dir_all(dir)
        .map_err(|e| SourceError::new(ErrorCode::Source, format!("can't create audio folder: {e}")))?;

    let basename = cache::file_stem(&track.title, track.artist.as_deref(), source.id(), source_id);
    let stream = source.open_stream(source_id, dir, &basename)?;
    if !is_local_stream_url(&stream.url) {
        // The player must only ever be pointed at our own local server.
        return Err(SourceError::new(ErrorCode::Source, "the music source returned an unexpected stream address"));
    }
    Ok(PreparedAudio { url: stream.url, cached: stream.cached })
}

/// The track's video for showing alongside the audio: only ever from the local server.
pub fn video(source: &dyn MusicSource, dir: &Path, track: &SourceTrack) -> Result<VideoStream, SourceError> {
    let source_id = track.source_id.trim();
    if source_id.is_empty() || source_id.len() > 64 || !source_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(SourceError::new(ErrorCode::InvalidRequest, "invalid track id"));
    }
    std::fs::create_dir_all(dir)
        .map_err(|e| SourceError::new(ErrorCode::Source, format!("can't create audio folder: {e}")))?;
    let video = source.open_video(source_id, dir)?;
    if !is_local_url(&video.url, "v/") {
        return Err(SourceError::new(ErrorCode::Source, "the music source returned an unexpected video address"));
    }
    Ok(video)
}

/// `http://127.0.0.1:<port>/s/<token>` and nothing else.
fn is_local_stream_url(url: &str) -> bool {
    is_local_url(url, "s/")
}

/// `http://127.0.0.1:<port>/<kind><token>`.
fn is_local_url(url: &str, kind: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://127.0.0.1:") else { return false };
    let Some((port, path)) = rest.split_once('/') else { return false };
    let Some(token) = path.strip_prefix(kind) else { return false };
    port.parse::<u16>().is_ok_and(|p| p > 0)
        && (16..=64).contains(&token.len())
        && token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::{AudioStream, SearchResult};
    use std::path::PathBuf;
    use std::sync::Mutex;

    /// Test double: records calls and returns a scripted stream.
    struct FakeSource {
        calls: Mutex<Vec<(String, PathBuf, String)>>,
        result: Result<AudioStream, ErrorCode>,
    }

    impl FakeSource {
        fn returning(url: &str) -> Self {
            Self {
                calls: Mutex::default(),
                result: Ok(AudioStream { url: url.into(), size_bytes: Some(10), cached: false }),
            }
        }
    }

    impl MusicSource for FakeSource {
        fn id(&self) -> &'static str {
            "fake"
        }
        fn display_name(&self) -> &'static str {
            "Fake"
        }
        fn search(&self, _: &str) -> Result<Vec<SearchResult>, SourceError> {
            unreachable!()
        }
        fn get_track(&self, _: &str) -> Result<SourceTrack, SourceError> {
            unreachable!()
        }
        fn open_stream(&self, id: &str, dir: &Path, basename: &str) -> Result<AudioStream, SourceError> {
            self.calls.lock().unwrap().push((id.into(), dir.into(), basename.into()));
            self.result.clone().map_err(|code| SourceError::new(code, "nope"))
        }
    }

    const GOOD_URL: &str = "http://127.0.0.1:51234/s/AbCdEfGhIjKlMnOpQrStUvWx";

    fn dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("tunewell-audio-{name}-{}", std::process::id()))
    }

    fn song(id: &str) -> SourceTrack {
        SourceTrack {
            source: "fake".into(),
            source_id: id.into(),
            title: "Karma Police".into(),
            artist: Some("Radiohead".into()),
            album: None,
            duration_ms: None,
            artwork_url: None,
            thumbnail_url: None,
            artist_refs: Vec::new(),
            source_url: None,
        }
    }

    #[test]
    fn asks_the_source_with_a_readable_file_name() {
        let source = FakeSource::returning(GOOD_URL);
        let prepared = prepare(&source, &dir("ok"), &song(" abc ")).unwrap();
        assert_eq!(prepared, PreparedAudio { url: GOOD_URL.into(), cached: false });
        let calls = source.calls.lock().unwrap();
        assert_eq!(calls[0].0, "abc");
        assert_eq!(calls[0].2, "Karma Police - Radiohead [fake-abc]");
        assert!(dir("ok").is_dir(), "folder is created");
    }

    #[test]
    fn rejects_ids_that_could_escape_the_folder() {
        let source = FakeSource::returning(GOOD_URL);
        for bad in ["", "   ", "../etc", "a/b", "a\\b", "a.b", "x".repeat(65).as_str()] {
            let err = prepare(&source, &dir("ids"), &song(bad)).unwrap_err();
            assert_eq!(err.code, ErrorCode::InvalidRequest, "{bad:?}");
        }
        assert!(source.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn only_local_stream_urls_reach_the_player() {
        for bad in [
            "https://rr3---sn-x.googlevideo.com/videoplayback",
            "http://localhost:5000/s/AbCdEfGhIjKlMnOpQrStUvWx",
            "http://127.0.0.1.evil.com:80/s/AbCdEfGhIjKlMnOpQrStUvWx",
            "http://127.0.0.1:0/s/AbCdEfGhIjKlMnOpQrStUvWx",
            "http://127.0.0.1:5000/other/AbCdEfGhIjKlMnOpQrStUvWx",
            "http://127.0.0.1:5000/s/short",
            "http://127.0.0.1:5000/s/AbCdEfGhIjKlMnOp/../x",
            "file:///C:/Windows/win.ini",
        ] {
            let err = prepare(&FakeSource::returning(bad), &dir("urls"), &song("abc")).unwrap_err();
            assert_eq!(err.code, ErrorCode::Source, "{bad}");
        }
    }

    #[test]
    fn source_errors_pass_through() {
        for code in [ErrorCode::Blocked, ErrorCode::NotFound, ErrorCode::Network] {
            let source = FakeSource { calls: Mutex::default(), result: Err(code) };
            assert_eq!(prepare(&source, &dir("errors"), &song("abc")).unwrap_err().code, code);
        }
    }

    #[test]
    fn videos_only_come_from_the_local_server() {
        assert!(is_local_url("http://127.0.0.1:5000/v/aaaaaaaaaaaaaaaaaaaaaaaa", "v/"));
        assert!(!is_local_url("http://127.0.0.1:5000/s/aaaaaaaaaaaaaaaaaaaaaaaa", "v/"), "an audio stream isn't a video");
        assert!(!is_local_url("https://rr1---sn-a.googlevideo.com/videoplayback", "v/"));
        assert!(!is_local_url("http://127.0.0.1:5000/v/../../etc", "v/"));
    }
}
