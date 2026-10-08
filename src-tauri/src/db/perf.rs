//! Benchmark of the UI's queries on a large library. Not part of the normal suite:
//!   cargo test --lib perf -- --ignored --nocapture

use super::models::NewTrack;
use super::*;
use std::time::Instant;

const TRACKS: usize = 20_000;
const LISTENS: usize = 100_000;
const DAY: i64 = 86_400_000;

fn build(path: &std::path::Path) -> rusqlite::Connection {
    let _ = std::fs::remove_file(path);
    let conn = open(path).unwrap();
    let now = now_ms();
    let started = Instant::now();
    atomic(&conn, |tx| {
        for i in 0..TRACKS {
            let t = tracks::upsert_track(
                tx,
                &NewTrack {
                    source: "youtube".into(),
                    source_id: format!("id{i:08}"),
                    title: format!("Song {i}"),
                    artist: Some(format!("Artist {}", i % 2000)),
                    album: Some(format!("Album {}", i % 4000)),
                    duration_ms: Some(200_000),
                    artwork_url: Some(format!("https://img/{i}-l")),
                    thumbnail_url: Some(format!("https://img/{i}-s")),
                    source_url: None,
                },
            )?;
            tracks::add_to_library(tx, t.id, now - (i as i64 % 365) * DAY)?;
        }
        let mut rng = 12345u64;
        let mut next = || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng
        };
        for _ in 0..LISTENS {
            // Skewed: low ids are played much more (like real listening).
            let id = 1 + ((next() % TRACKS as u64) * (next() % 100) / 100) as i64;
            let at = now - (next() % 365) as i64 * DAY;
            tracks::record_play(tx, id, at)?;
            let h = history::start(tx, id, at)?;
            history::finish(tx, h, Some(at + 200_000), 200_000)?;
        }
        for id in 1..=2_000 {
            favorites::add_at(tx, id, now - id * 1000)?;
        }
        for p in 0..50 {
            let pl = playlists::create(tx, &format!("Playlist {p}"))?;
            let size = if p == 0 { 2_000 } else { 40 };
            for k in 0..size {
                playlists::add_track(tx, pl.id, 1 + ((p * 97 + k * 13) % TRACKS) as i64)?;
            }
        }
        Ok(())
    })
    .unwrap();
    println!("built: {TRACKS} songs, {LISTENS} listens, 2000 favorites, 50 playlists in {:?}", started.elapsed());
    conn
}

fn time<T>(label: &str, f: impl Fn() -> T) -> T {
    let _ = f(); // warm the page cache, as in real use
    let runs = 5;
    let started = Instant::now();
    let mut out = None;
    for _ in 0..runs {
        out = Some(f());
    }
    println!("{:>8.2} ms  {label}", started.elapsed().as_secs_f64() * 1000.0 / runs as f64);
    out.unwrap()
}

#[test]
#[ignore]
fn query_speed_on_a_large_library() {
    let path = std::env::temp_dir().join("tunewell-perf.db");
    let conn = build(&path);
    let now = now_ms();
    use tracks::LibraryOrder::*;
    time("library: recently played (200)", || tracks::library(&conn, RecentlyPlayed, 200).unwrap().len());
    time("library: recently added (200)", || tracks::library(&conn, RecentlyAdded, 200).unwrap().len());
    time("library: most played, all time (200)", || tracks::library(&conn, MostPlayed, 200).unwrap().len());
    time("library: most played, 4 weeks (200)", || tracks::most_played_since(&conn, now - 28 * DAY, 200).unwrap().len());
    time("history: first page (100)", || history::page(&conn, None, 100).unwrap().len());
    let mid = history::page(&conn, None, 50_000).unwrap().last().unwrap().started_at;
    time("history: a page deep in the past (100)", || history::page(&conn, Some(mid), 100).unwrap().len());
    time("favorites: all (2000)", || favorites::list(&conn).unwrap().len());
    time("playlists: grid with covers (50)", || crate::playlists::summaries(&conn).unwrap().len());
    time("playlists: open the 2000-song one", || crate::playlists::detail(&conn, 1).unwrap().entries.len());
    time("cache policy: songs in playlists in use", || playlists::tracks_in_playlists_used_since(&conn, now - 90 * DAY).unwrap().len());
    time("settings: all", || crate::settings::get_all(&conn).unwrap().len());
    time("save a played song (upsert)", || {
        tracks::upsert_track(&conn, &NewTrack { source: "youtube".into(), source_id: "id00000007".into(), title: "Song 7".into(), ..Default::default() }).unwrap()
    });
    if std::env::var_os("TUNEWELL_PERF_KEEP").is_none() {
        let _ = std::fs::remove_file(&path);
    }
}
