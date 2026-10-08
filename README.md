# Tunewell

Personal Windows desktop music player. Tauri 2 + React 19 + TypeScript + Vite + Tailwind 4.

Current milestone: **Search with filters** (All / Songs / Artists / Albums / Playlists; open public playlists and albums). Also: recommendations, New releases, YouTube playlists, artist pages, Spotify import from CSV. Testing: docs/TESTING.md; limits: docs/KNOWN_ISSUES.md. Play a search result (hover + play, double-click, or Enter); right-click or ⋯ for Play next / Add to queue.

## Prerequisites (Windows)

Check first: `npm run check-env` (works from cmd or PowerShell)

- Node.js 20+ (22 LTS recommended)
- Rust stable, MSVC toolchain (`rustup default stable-msvc`)
- Visual Studio 2022 Build Tools with "Desktop development with C++"
- WebView2 Runtime (preinstalled on Windows 11)
- Python 3.10+ (for the music-source service)
- Node.js 22+ on PATH (yt-dlp uses it to solve YouTube's playback challenges)

## Run

```powershell
npm install
npm run setup:python   # creates/updates services\.venv (re-run after pulling changes)
npm run tauri dev      # first run compiles Rust deps: several minutes, later runs are fast
```

`npm run dev` runs the UI alone in a browser at http://localhost:1420 (no native window).

## Checks

```powershell
npm run typecheck      # TypeScript
npm run build          # frontend production build
npm test               # UI (Vitest) + Python + Rust tests (offline)
npm run test:coverage  # UI and Python tests with coverage reports
npm run test:live      # real YouTube search through the full Rust -> Python chain (needs internet)
npm run source:search -- "Radiohead"   # try the Python service by hand
```

If YouTube changes something and search or playback breaks, update the libraries first:
`services\.venv\Scripts\python -m pip install -U ytmusicapi "yt-dlp[default]"`, then pin the
new versions in `services/requirements.txt`.

Playback streams while the track downloads: the audio service serves the growing file from a
local server on `127.0.0.1` (random port, unguessable per-track links). Finished files form the
cache (default `%LOCALAPPDATA%\com.personal.tunewell\audio`, or a `Tunewell cache` folder inside
a location chosen in Settings). Every played song is cached. Songs not played for a while (default
1 month) are removed, except songs in playlists played or edited in the last 3 months. Over the
size limit (default 2 GB), unprotected songs played longest ago go first, protected ones only as a
last resort. A cached file that fails to play is deleted and downloaded again.
Files are named after the song, e.g. `Karma Police - Radiohead [youtube-nbCOAPR33ME].webm`; the
bracketed part keeps names unique and marks the file as the app's. Cache operations only ever
touch files ending in `[<source>-<id>].<ext>` (or the older `<source>-<id>.<ext>`), plus their
`.part` downloads.

If playback fails, `npm run diagnose:network` checks proxies, server reachability (including
YouTube's fallback servers) and which network path each connection uses.

## Data

The library database is `%APPDATA%\com.personal.tunewell\tunewell.db`, created and migrated
automatically at startup. To change the schema, add `src-tauri/migrations/000N_name.sql` and
append it to the list in `src-tauri/src/db/migrations.rs`; never edit a shipped migration.

## Structure

```text
src/
  App.tsx                 shell: sidebar | main, player bar pinned below
  navigation.ts           view ids + sidebar items (state-based, no router)
  components/layout/      Sidebar, PlayerBar
  components/ui/          Artwork, Slider, PageHeader, EmptyState, icons
  views/                  Home, Search, Favorites, Playlists, History, Settings
  player/                 AudioPlayer service (load/play/pause/seek/volume) + tests
  sources/                MusicSource interface for the UI + Tauri-backed implementation
  search/                 search state (debounce, latest-wins) + tests
  queue/                  queue model (pure, list + cursor), controller wiring it to the player,
                          recovery (skip/retry policy), persistence (save/restore), tests
  library/                library API, play tracker (what counts as a play, history updates), library store, tests
  history/                paged history store, tests
  recommendations/        taste profile, engine (candidates, ranking, sections), store (saved, refreshed 12-hourly)
  artists/                artist store (pages and albums from the music source, kept 10 min), tests
  import/                 playlist import: CSV + Spotify export reader (the only Spotify code), matcher, session
  cache/                  cache settings API
  settings/               settings store (mirrors the Rust list), theme, startup settings, tests
  system/                 media session (Windows media controls, media keys), title, notifications,
                          keyboard shortcuts, tray actions; each part optional and independent
  components/settings/    Playback, Storage and Application sections, shared controls
  favorites/              favorites API + store (instant hearts, ordered saves), tests
  playlists/              playlists API + store (optimistic edits), add-to-playlist picker, tests
  components/playlists/   cover mosaic, add-to-playlist dialog
  components/tracks/      shared track list (search, library)
  components/queue/       queue panel (drag to reorder)
  components/search/      results list (keyboard-selectable) and loading skeleton
  lib/format.ts           duration formatting
src-tauri/
  migrations/             SQL schema migrations, applied in order
  src/db/                 connection + migration runner, models, one repository per table group
  src/source/             MusicSource trait, generic sidecar client, YouTube implementation
  src/audio.rs            asks the source for a stream; only local stream URLs reach the player
  src/cache.rs            CacheManager: index, size limit (LRU), location, clear, repair
  src/source/youtube.rs   also: artwork sizes (the only code that knows YouTube image URLs)
  src/settings.rs         key/value settings
  src/tray.rs             tray icon and menu, minimize to tray, window title
  src/library.rs          library + favorites operations behind the commands
  src/playlists.rs        playlist operations behind the commands
  src/commands.rs         Tauri commands called by the UI
  src/lib.rs              app setup: database + source registered at startup
  test-fixtures/          scripted fake service for Rust tests
services/                 Python music-source service (the only YouTube-specific code)
  tunewell_source/        protocol loop, YouTube Music adapter, yt-dlp fetcher, stream server
  tools/                  diagnose_audio.py, diagnose_network.py
  tests/                  adapter and protocol tests (no network)
scripts/check-env.ps1     environment check (Step 0)
```

## Troubleshooting

Logs: `%LOCALAPPDATA%\com.personal.tunewell\logs\tunewell.log` (also shown in Settings > Troubleshooting).
At most 3 files of 1 MB. Each failed song is logged with its reason; the music service's own
messages are included.

## Performance checks

- Database speed on a large generated library (20,000 songs, 100,000 listens):
  `cd src-tauri && cargo test --lib perf -- --ignored --nocapture`
- Each song's start time is logged, e.g. `[perf] "Karma Police" started 108 ms after it was
  requested`; for a song that follows automatically this is the gap between songs.
