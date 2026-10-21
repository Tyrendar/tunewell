# Testing Tunewell

## Automated tests

| Command | What it runs |
|---|---|
| `npm test` | Everything: UI (Vitest), Python (unittest), Rust (cargo test). Needs no internet. |
| `npm run test:coverage` | UI and Python tests with coverage reports (`coverage/index.html` for the UI). |
| `npm run test:live` | Real YouTube: search, lookup, download, stream, artwork sizes. Needs internet. |
| `cd src-tauri && cargo test --lib perf -- --ignored --nocapture` | Database speed on a generated library of 20,000 songs. |
| `cd src-tauri/gen/android && ./gradlew :app:testX86_64DebugUnitTest` | The Android equalizer engine (EqEngine.kt) against the TypeScript reference's vectors (`contracts/dsp_vectors.json`, regenerated with `UPDATE_CONTRACTS=1 npx vitest run src/audio`). |

What the suites cover:

- **UI** (about 215 tests): every store and controller (search, player, queue, library,
  favorites, playlists, history, settings, recovery, saving the queue, prefetch), and the
  main screens rendered and used the way a person would (track lists, player bar, dialogs,
  search to playback, settings).
- **Python** (about 90 tests): the YouTube adapter against recorded responses, error
  classification, the streaming server, downloads through the real yt-dlp against a local
  test server, server fallback behind a VPN, prefetch scheduling.
- **Rust** (about 115 tests): the database (migrations, every repository), the cache
  (limits, expiry, playlist protection, never touching other files), settings, commands'
  logic, and the real Python service answering every method the app uses.
- **Contracts:** `contracts/search_result.json` is the Python adapter's real output; the
  Python, Rust and UI tests all check it, so a field renamed on one side fails a test.
  After an intended change, regenerate it with `UPDATE_CONTRACTS=1` (Python test).

Key safety rules were checked by breaking them on purpose and confirming a test fails
(e.g. the cache deleting a non-cache file, an endless repair loop, prefetch competing
with playback, a misnamed service method, waiting for animation frames at startup).

## Manual checklist (Windows)

Run with `npm run tauri dev`. Each item: what to do, then what you should see.

### Search
- [ ] Type an artist. **Results appear after a short pause, with artwork, artist, album, length.**
- [ ] Type a few more letters, then backspace to the earlier query. **Its results come back instantly.**
- [ ] Arrow keys move through the results; Enter plays the selected one.
- [ ] Search "hiphop". **All: top songs, then rows of artists, playlists, albums (each with See all).**
- [ ] Switch filters (Songs, Artists, Albums, Playlists; also ←/→ on the filter row). **Instant, no new search.**
- [ ] Open a playlist from the results. **Its songs, Play / Shuffle; "‹ Search" returns to the same
      results and filter.** Save to my playlists → the import reads all its songs.
- [ ] Open an album from the results; Save. **A playlist with its songs; saving again opens that one.**
- [ ] Paste a playlist link into search. **That playlist appears under Playlists.**
- [ ] Search for music that exists only as a YouTube video (not in YouTube Music's song
      catalogue). **It appears among the results, with a tidy title.**
- [ ] Paste a YouTube link (youtube.com, youtu.be or music.youtube.com) into search. **Exactly
      that video appears, and plays.**
- [ ] Disconnect from the internet and search. **A clear "can't connect" message with Retry.**

### Playback
- [ ] Play a song. **It starts within a few seconds; the seek bar shows downloaded audio.**
- [ ] Drag the seek bar. **The time follows the mouse; playback jumps on release.**
- [ ] Play the same song again later. **It starts almost instantly (cached).**
- [ ] With the internet off, play a song you've played before. **It plays (from the cache).**
- [ ] Space pauses and resumes (when not typing in the search box).

### Queue
- [ ] From a song's ⋯ menu: Play next, Add to queue. **The queue panel shows them in order.**
- [ ] Drag a song in the queue panel; Alt+↑/↓ moves the selected one.
- [ ] Shuffle on, then off. **Off restores the original order.**
- [ ] Repeat: off → queue → song (badge "1"). **Next always moves on, even when repeating one song.**
- [ ] Let a queue play unattended. **Songs after the first start with almost no pause** (log:
      `[perf] … started … ms`).

### Playlists and favorites
- [ ] Create a playlist from ⋯ → Add to playlist… → New playlist. **"Added to …" message.**
- [ ] Add the same song twice; reorder by dragging; remove one copy. **The right copy is removed.**
- [ ] Rename and delete a playlist (delete asks first).
- [ ] Heart songs from search, the player bar and a playlist. **They appear in Favorites, newest first.**
- [ ] Play all / Shuffle on Favorites and on a playlist.

### Import from Spotify
- [ ] Export one of your playlists as CSV (e.g. exportify.app). Playlists → Import from Spotify →
      Choose CSV file. **Progress, then Matched / Uncertain / Not found counts.**
- [ ] Under "Check these", pick a different candidate or search; skip one. **Counts update.**
- [ ] Import. **A normal playlist opens: "imported from Spotify just now".**
- [ ] Import the same file again. **"You imported this playlist before" (Update selected); songs
      matched last time are reused without searching.**
- [ ] Choose a file that isn't an export (any other CSV). **A clear message; nothing changes.**

### Recommendations and new releases
- [ ] After some listening, open Home. **"Recommended for you", "Because you listen to X", "More like
      Y", "Discover", "Rediscover" (once songs you loved go unplayed for a month), "New releases".**
- [ ] Songs you play constantly aren't in Recommended; artists you keep skipping never appear.
- [ ] Skip a few songs early (Next within seconds), then Refresh. **Those songs don't come back.**
- [ ] Refresh a few days in a row. **The selection changes (shown-but-not-played songs give way).**
- [ ] New releases (sidebar). **Your artists' releases from this year or last first; then singles,
      albums, trending. A release opens/plays.**
- [ ] Offline: Refresh. **"Couldn't update recommendations"; the previous ones stay.**

### YouTube playlists
- [ ] Playlists → Add YouTube playlist → paste a public playlist link (youtube.com or
      music.youtube.com). **Progress "N of M videos", then: Songs / Unavailable / Repeated counts,
      the unavailable videos with reasons, the playlist's cover.**
- [ ] Import. **A normal playlist with the YouTube cover and description; it plays.**
- [ ] Add the same link again. **"You imported this playlist before": Update replaces its songs
      with the playlist's current ones.**
- [ ] A large playlist (500+): progress moves; Cancel stops it.
- [ ] Paste a single-video link and your Liked videos link (list=LL). **Each is refused with the reason.**
- [ ] With the internet off, read a playlist. **A clear "couldn't reach YouTube" message.**

### Artist pages
- [ ] Click an artist name under a song (search, a playlist, the player bar, Song info). **Their page
      opens: artwork, Play/Shuffle, Popular, Albums, Singles & EPs, Appears on, Similar artists.**
- [ ] With two artists on a song ("A, B"), each name opens its own page.
- [ ] Open an album: **its tracks appear underneath; Play plays it.**
- [ ] A similar artist opens their page. Going back to an artist seen recently is instant.
- [ ] Keyboard: select a song, open its menu (Shift+F10). **"Go to <artist>" entries.**

### Library and history
- [ ] Listen to a song for more than 30 seconds. **It appears in History (Today) and Recently played.**
- [ ] Skip a song after a few seconds. **It doesn't appear in History.**
- [ ] Library → Most played → Last 4 weeks.

### Cache (Settings → Storage)
- [ ] The usage bar matches roughly what you've played.
- [ ] Lower the maximum size below the usage. **Least recently played songs are removed.**
- [ ] Change… the location to another folder, confirm. **New downloads appear in a
      "Tunewell cache" folder there; your own files in that folder are untouched.**
- [ ] Clear the cache (asks first). **Usage drops to 0.**

### Restart and errors
- [ ] Pause mid-song, close the app, reopen. **Same queue, same song, same position; nothing
      downloads until you press play.**
- [ ] End the app in Task Manager while playing, reopen. **Same as above (position within ~5 s).**
- [ ] Queue a song YouTube has removed between two good ones. **It's skipped with a message.**
- [ ] Settings → Troubleshooting → Copy folder path; open it. **`tunewell.log` lists what happened.**

### Windows integration
- [ ] While playing, open the media controls (Quick Settings or the volume pop-up). **Tunewell
      shows the song with artwork; play/pause/next work there.** (If not: see KNOWN_ISSUES.md.)
- [ ] Keyboard media keys work while another app has focus.
- [ ] The taskbar window title shows the song.
- [ ] Tray icon: right-click menu (Play/Pause, Next, Previous, Show, Quit); left-click shows the window.
- [ ] Settings → Minimize to tray on; minimize. **The window hides to the tray.**
- [ ] With another window focused, let a song change. **A notification** (labelled "Windows
      PowerShell" in development builds).
- [ ] Start Tunewell again while it's running. **The existing window comes forward; no second copy.**

### Settings
- [ ] Theme: Light, then Match Windows (switch Windows' app mode; Tunewell follows).
- [ ] Volume at startup, Shuffle/Repeat at startup "As I left it": restart and check.
- [ ] Start minimized: restart. **Starts in the tray.**
