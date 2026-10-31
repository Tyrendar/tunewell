# Tunewell

A personal music player for **Windows** and **Android**, playing music from YouTube Music.
One codebase: a React UI and a Rust core (library, playlists, cache) shared by both apps,
with a small Python service (ytmusicapi + yt-dlp) that finds and downloads the audio.

Tauri 2 · React 19 · TypeScript · Vite · Tailwind 4 · Rust · SQLite · Python 3

This repository is private and the app is for personal use: it relies on unofficial
YouTube interfaces and isn't distributed.

## Features

**Both apps**

- **Search** songs, artists, albums, playlists and channels (filters: All / Songs / Artists / Albums /
  Playlists / Channels), or paste a YouTube video, playlist or channel link.
- **Artist pages:** popular songs, albums, singles & EPs, songs they appear on, similar artists.
  An album opens underneath on Windows, as its own page on Android.
- **Channel pages** for any YouTube channel (podcasts, audiobooks, video essays, ...): all of its
  uploads, newest to oldest, oldest to newest or most popular first, more loading as you scroll;
  playable like songs. A video's channel name opens its channel page.
- **Follow** artists and channels: new releases and uploads are checked in the background and
  shown first under *New releases* (artists and channels in separate lists), with a badge until
  you've seen them.
- **Home:** recently played, plus recommendations built locally from your listening (plays,
  completion, skips, favorites, every song in your playlists, imported ones too, and the artists
  you follow): recommended for you, discover, rediscover, new releases and trending. Picks come
  from your artists, their similar artists (named by more of yours first) and radios of songs
  you love (a different few each time, at most two per artist); a song suggested by several of
  them ranks higher. Charts and trending songs stay in their own section. **Exclude from taste profile** (a song's or playlist's menu) leaves
  it out: its listening doesn't count and nothing like it is recommended (Settings >
  Recommendations lists what's left out, to take it back in).
- **Library:** recently played, recently added and most played; **History** of every listen.
- **Playlists:** create, rename, reorder (drag, or Alt+↑/↓ on Windows), search inside a
  playlist, sort (custom order, most listened, recently played, title; downloaded first/last
  on Android), and **recommended songs** at the bottom to add with one tap.
  **Favorites** works like a playlist and is shown first among them. Songs in a playlist twice
  are marked **Duplicate** (and counted on the Playlists page); **Remove duplicates** keeps the
  first of each. **Add to playlist** says which playlists have the song already, and adding it
  to one of those again asks first (Add anyway / Cancel).
- **Import** a public YouTube playlist (and update it later), or a Spotify playlist from an
  exported CSV file.
- **Show video:** switch the playing song, podcast or video essay to its video and back at any
  time (player bar on Windows, full-screen player on Android). The audio keeps playing as it is;
  the video (at most 480p, muted) follows it and is streamed only while shown, never downloaded.
  Small drifts are evened out by playing the video slightly faster or slower (no jumps).
- **SponsorBlock:** sponsor reads, self-promotion, subscribe reminders and the non-music parts of
  music videos are skipped, as marked by SponsorBlock's community (only a 4-character hash prefix
  of the video id is sent). After a skip, **Play it** is offered for 2 seconds: it goes back to
  where the skip started and plays that part. Can be turned off in Settings > Playback.
- **Lyrics** (player bar on Windows, full-screen player on Android): a song's lyrics from YouTube
  Music (Musixmatch and others), timed line by line when available: the current line stands
  out and stays in view, and tapping a line plays from there. For anything without lyrics
  (podcasts, talks, video essays, many music videos) the video's subtitles are shown instead:
  ones people wrote first, else YouTube's automatic captions in the original language, with a
  picker for the other subtitle languages. Works next to Show video (pictures and subtitles).
  **Translate** shows each line's translation under it, in time with it (Google Translate, line
  by line; English by default, other languages to pick).
- **10 seconds back / forward** buttons in the player, and in Android's notification and
  lock-screen controls (Windows media controls get them too where Windows shows them).
- **Queue:** play next, add to queue, reorder, shuffle and repeat. Shuffle plays every song once
  before repeating any, songs not heard in the last week first, and reshuffles each round on repeat.
  Songs you add wait right after the playing one, ahead of the rest: Add to queue puts a song
  at the end of those, Play next at their front (a b c, add d: a d b c, add e: a d e b c, play
  next f: a f d e b c). They stay first when shuffling and when another list is played, and are
  marked in the queue.
- **Cache:** every played song is kept for offline replay, with a size limit and expiry;
  favorites and songs in playlists you use or keep downloaded are protected (details below).
  **Remove from cache** (Remove download on Android) frees a song's space from its menu, or a
  whole playlist's / Favorites' from the playlist's menu.
- Light / dark / system theme; the queue and playback position are restored at startup.

**Windows**

- Sidebar and player bar layout, Windows media controls and media keys, song-change
  notifications, tray icon (minimize to tray), keyboard shortcuts (Space, Ctrl+←/→, Ctrl+↑/↓).
- Choose where the cache is kept.

**Android**

- Phone layout: bottom tabs, mini player, full-screen player.
- Background playback with notification and lock-screen controls, headset and Bluetooth
  buttons, audio focus (pauses for calls and other apps; unplugging headphones pauses).
- **Download** whole playlists (or Favorites) for offline listening; downloaded songs are marked.
  A downloaded playlist stays downloaded: songs added to it later (by hand, by favoriting, or by
  updating an import) are downloaded too, missing ones are fetched again at startup, and the
  cache never removes its songs. Tapping **Downloaded** (or the playlist's menu) removes the
  download; songs another downloaded playlist keeps stay.
- **Equalizer** (More > Equalizer, or Settings > Playback), for Tunewell's sound only, on every
  output (speaker, headphones, Bluetooth). **Simple:** ten sliders (31 Hz to 16 kHz) with
  presets; boosts lower the volume just enough not to distort. **Advanced:** up to 20
  parametric bands like Peace / Equalizer APO: peak, low/high shelf, low/high-pass and notch,
  each with frequency, gain and Q, for both channels or left/right only; a preamp (with Auto),
  a response graph whose points can be dragged, saved presets, and Equalizer APO text import
  and export (e.g. AutoEQ headphone corrections). A limiter keeps peaks from clipping. It runs
  inside the native player (`EqProcessor.kt`); its maths is tested against the TypeScript
  reference (`src/audio/dspEngine.ts`) with shared vectors (`contracts/dsp_vectors.json`). The
  Windows build leaves the equalizer out entirely (`__EQUALIZER__` in `vite.config.ts`).
- **Sound effects** (More > Sound effects, or **Effects** in the full player): speed (0.5–1.5×),
  pitch (±12 semitones, or following the speed like a record), reverb, and vocal removal for
  karaoke, with presets (Slowed + reverb, Sped up, Karaoke, Concert hall). They stay on for
  every song until turned off, and the video keeps pace. Speed and pitch are the player's own;
  reverb (Freeverb) and vocal removal (the centre of the mix, keeping its bass) run in
  `SoundFxProcessor.kt`, before the equalizer. Android only, like the equalizer.
- The YouTube downloader (yt-dlp) updates itself without a new APK.
- Back closes overlays, then returns to earlier pages; at the start it sends the app to the
  background instead of closing it, so music keeps playing.

## How it fits together

| Part | Windows | Android |
|---|---|---|
| UI | React in WebView2: sidebar + player bar | the same React UI in Android's WebView: tabs + mini player (`src/components/mobile`) |
| Core | Rust (`src-tauri/src`): SQLite library, playlists, cache, settings | the same Rust code |
| Music service (`services/tunewell_source`) | Python child processes, from `services/.venv` | Python embedded in the app (Chaquopy) |
| yt-dlp's JavaScript runtime | Node.js on PATH | QuickJS-ng, built from `src-tauri/android/quickjs` |
| Playback | WebView `<audio>` | ExoPlayer (Media3) in a media service |
| Media controls | Windows media session, tray | notification, lock screen, headset/Bluetooth |

Only `services/` knows about YouTube (plus artwork sizes in `src-tauri/src/source/youtube.rs`).
Songs stream while they download: the music service serves the growing file from a local
server on `127.0.0.1` (random port, unguessable per-song links), and the finished file stays
in the cache. Platform differences live in `src/platform/` (UI) and
`#[cfg(target_os = "android")]` (Rust). More on the Android app: [docs/ANDROID.md](docs/ANDROID.md).

## Windows

### Prerequisites

Check with `npm run check-env` (cmd or PowerShell).

- Node.js 22 LTS (20+ builds the UI; yt-dlp needs Node 22+ on PATH to solve YouTube's
  playback challenges)
- Rust stable with the MSVC toolchain (`rustup default stable-msvc`)
- Visual Studio 2022 Build Tools with "Desktop development with C++"
- WebView2 Runtime (preinstalled on Windows 11)
- Python 3.10+ for the music service

### Run

```powershell
npm install
npm run setup:python   # creates/updates services\.venv (re-run after pulling changes)
npm run tauri dev      # first run compiles the Rust dependencies (several minutes)
```

`npm run dev` runs the UI alone in a browser at http://localhost:1420 (no native window, no music service).

`npm run tauri build` makes an NSIS installer under `src-tauri/target/release/bundle/nsis/`.
The Windows app finds the music service in this repository's `services/.venv` (or
`TUNEWELL_PYTHON`), so it runs on the machine that has this checkout; it isn't a
self-contained installer for other PCs.

### Keeping YouTube working

YouTube changes from time to time. If search or playback breaks, update the libraries:

```powershell
services\.venv\Scripts\python -m pip install -U ytmusicapi "yt-dlp[default]"
```

then pin the new versions in `services/requirements.txt` (and `services/requirements-android.txt`
for the next APK). `npm run diagnose:network` checks proxies and which servers are reachable
when playback fails; `npm run diagnose:audio` checks which YouTube player and network path can stream a song.

## Android

The full setup and its pitfalls are in [docs/ANDROID.md](docs/ANDROID.md). In short:

- Android Studio with SDK platform 37 and the NDK; `JAVA_HOME` (Android Studio's `jbr`),
  `ANDROID_HOME` and `NDK_HOME` set
- `rustup target add aarch64-linux-android x86_64-linux-android`
- Windows Developer Mode on (Tauri links the Rust library into the Android project)
- Python 3.13 on the build machine (Chaquopy uses it to prepare the app's packages)

```powershell
npx tauri android build --apk --split-per-abi --target aarch64 --target x86_64
```

The phone APK is `src-tauri/gen/android/app/build/outputs/apk/arm64/release/app-arm64-release.apk`
(about 23 MB; `x86_64` is for the emulator). 64-bit phones only: the embedded Python has no
32-bit builds. Install it by copying it to the phone (allow installing from that app), or
`adb install -r <apk>`. Without `src-tauri/gen/android/keystore.properties` (git-ignored),
release APKs are signed with the debug key: fine for your own phone, not for publishing.
Installing a build signed with a different key requires uninstalling the old app first (which
deletes its library).

The phone needs to reach YouTube (a VPN where YouTube is blocked). The yt-dlp version in use
is shown in Settings > Troubleshooting, which can check for an update or go back to the
built-in version.

## Data and cache

| | Windows | Android |
|---|---|---|
| Library database | `%APPDATA%\com.personal.tunewell\tunewell.db` | app-private storage |
| Cache | `%LOCALAPPDATA%\com.personal.tunewell\audio`, or a `Tunewell cache` folder in a location chosen in Settings | `/data/user/0/com.personal.tunewell/audio` (no storage permission needed) |
| Logs | `%LOCALAPPDATA%\com.personal.tunewell\logs\tunewell.log` | app-private storage |

Logs are shown in Settings > Troubleshooting (at most 3 files of 1 MB; each failed song is
logged with its reason, including the music service's messages).

Cache rules (Settings > Storage): songs not played for a while (default 1 month) are removed,
except favorites and songs in playlists played or edited in the last 3 months. Over the size
limit (default 2 GB), unprotected songs played longest ago go first, protected ones only as a
last resort. A cached file that fails to play is downloaded again. Files are named after the
song, e.g. `Karma Police - Radiohead [youtube-nbCOAPR33ME].webm`; cache operations only ever
touch files ending in `[<source>-<id>].<ext>` (or the older `<source>-<id>.<ext>`) and their
`.part` downloads.

The database is created and migrated at startup. To change the schema, add
`src-tauri/migrations/000N_name.sql` and append it to the list in
`src-tauri/src/db/migrations.rs`; never edit a migration that has shipped.

## Checks

```powershell
npm run typecheck      # TypeScript
npm run build          # UI production build
npm test               # UI (Vitest) + Python + Rust tests, offline
npm run test:coverage  # UI and Python tests with coverage reports
npm run test:live      # real YouTube through the full Rust -> Python chain (needs internet)
npm run source:search -- "Radiohead"   # try the Python service by hand
```

The Android equalizer engine: `cd src-tauri/gen/android && ./gradlew :app:testX86_64DebugUnitTest`.

Database speed on a generated large library (20,000 songs, 100,000 listens):
`cd src-tauri && cargo test --lib perf -- --ignored --nocapture`. Each song's start time is
logged, e.g. `[perf] "Karma Police" started 108 ms after it was requested`.

Manual test steps: [docs/TESTING.md](docs/TESTING.md). Known limits: [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md).

## Structure

```text
src/                         React UI (shared by Windows and Android)
  App.tsx, navigation.ts     shell and pages (state-based, no router)
  platform/                  Windows/Android differences, Android back button
  views/                     Home, Search, Library, Playlists, Playlist, Favorites, History,
                             New releases, Artist, Album/playlist, Import, Settings
  components/                layout (sidebar, player bar), mobile (tabs, mini/full player),
                             tracks (shared song list), playlists, home shelves, queue, ui
  player/                    audio player (WebView) and native player bridge (Android)
  audio/                     equalizer: filters, presets, APO text, settings, reference engine
  queue/                     queue model, controller, shuffle, recovery, saving, prefetch
  library/ history/          library API, what counts as a play, history
  playlists/ favorites/      stores with instant (optimistic) edits
  artists/                   artist pages, followed artists and their new releases
  recommendations/           taste profile, ranking engine, saved/refreshed recommendations
  search/ import/ cache/     search state, playlist import, cache and offline downloads
  settings/ system/          settings, theme; media session, notifications, shortcuts, tray
src-tauri/
  src/                       Rust core: commands, db/ (one repository per table group),
                             cache, library, playlists, recommendation signals, tray,
                             source/ (MusicSource trait, desktop sidecar, Android bridge),
                             native_player.rs (Android player and system bars)
  migrations/                SQL migrations, applied in order
  android/quickjs/           QuickJS-ng sources (yt-dlp's JavaScript runtime on Android)
  gen/android/               Android project: Kotlin (player service, Python bridge), Gradle
services/                    Python music service (the YouTube-specific code)
  tunewell_source/           protocol, YouTube Music adapter, yt-dlp download and stream
                             server, offline download queue, yt-dlp updater (Android)
  tests/  tools/             tests (no network); network and audio diagnostics
scripts/                     environment check, Python setup
docs/                        Android, testing, known issues
```
