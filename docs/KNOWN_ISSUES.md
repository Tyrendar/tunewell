# Known issues and limitations

Collected while building Steps 1–18. "Unverified" means it couldn't be tested in the Linux
development sandbox and needs checking on Windows.

## Unverified on Windows

| Area | Status | If it doesn't work |
|---|---|---|
| Windows media controls and media keys (WebView2 + Media Session API) | Works on Linux (MPRIS); WebView2 not tested | Replace with native Windows media controls via the `souvlaki` crate |
| Choosing a cache folder in the Windows folder dialog | The dialog opens; the backend is unit-tested | Report what happens after confirming |
| Restoring from the tray by clicking the icon | The tray menu works; clicking couldn't be tested | Use the tray menu's "Show Tunewell" |
| Start minimized when Windows has no tray | Decision unit-tested only | Windows normally always has a tray |
| `content-visibility` on long lists (smoother scrolling) | Not measurable in the sandbox | Harmless if it has no effect |
| Real-YouTube artwork sizes (544 px / 120 px) | Unit-tested; `npm run test:live` checks it | Artwork stays at its original size |

## Known bugs and rough edges

- **Notifications in development builds** are labelled "Windows PowerShell". Fixed by
  installing the app (Step 19), which registers its own name with Windows.
- **A removed YouTube song takes about a second longer to skip**, because the music service
  first tries a second YouTube player type (which sometimes works when the first doesn't).
- **Listening time can be lost if the app is closed mid-song:** up to 30 seconds of a
  history entry's listened time, and up to 5 seconds of the saved playback position.
- **A song skipped before its download finishes isn't kept;** its partial file is deleted
  after a day. (At typical speeds a song you actually listen to finishes downloading.)
- **Only the next song is prefetched;** jumping further ahead in the queue still waits for it
  to load.
- **YouTube can change at any time.** Search (ytmusicapi) and playback (yt-dlp) use
  unofficial interfaces; bot checks show as "YouTube refused it". Updating the pinned
  versions in `services/requirements.txt` is the usual fix.

## Limitations by design

- **Recommendations** are a local, rule-based ranking (no machine learning). The weights are
  first guesses, documented in `src/recommendations/profile.ts` and `engine.ts`, and not yet tuned
  on real listening. YouTube's metadata has no genres, so "styles" come from similar artists.
  Skips are recorded from Feature 4 on (earlier listening has none). "New" releases means this
  year or last (the source gives years only). A refresh makes about 15 YouTube Music requests,
  so recommendations update every 12 hours or on Refresh. With a small library, "Recommended
  for you" can hold fewer than 20 songs.

- **YouTube playlists** are read as they are at import time; importing again (Update) brings them
  up to date and replaces the playlist's songs, including any reordering done in Tunewell. Each
  song's artist is its channel name ("Artist - Topic" channels give the real artist); there's no
  album information. Private, deleted, members-only and live videos are left out (listed with
  reasons). Personal lists (Liked videos, Watch later) are private and can't be read. Up to
  10,000 videos per playlist. Not verified against real YouTube in development (sandbox).

- **Artist pages** show what YouTube Music's artist page lists: up to 20 popular songs and the
  albums/singles shown there (not an artist's complete discography). "Appears on" is derived
  from a song search (songs crediting the artist, but not as main artist), so it can miss some.
  Songs saved before artist pages existed find their artist by name, which can pick the wrong
  one when two artists share a name. Pages are fetched live and remembered for 10 minutes.
  Followed artists and channels are checked at startup and every 6 hours while the app is open.
  Channel pages list a channel's latest 30 uploads (its Videos tab), read with yt-dlp from YouTube
  itself; upload dates are YouTube's approximate "3 days ago". Live streams are left out.

- **Spotify import is from an exported CSV file**, not a playlist link. Since February 2026,
  Spotify only gives an app the songs of playlists the signed-in user owns or collaborates on,
  and only if the app owner has Premium; export tools face the same rule. Exports contain no
  playlist description or cover, so the cover comes from the matched songs.
- Importing many songs takes about a second each (one YouTube Music search per song); searches
  you make meanwhile wait behind at most one of them.

- One music source: YouTube Music. No local files, other services, or accounts.
- Search finds songs and videos (up to 20 + 10, shown together under Songs), artists (10), albums
  (12) and playlists (12): five YouTube Music searches in parallel per query. Playlists come from
  YouTube Music's search (community and featured playlists); a YouTube-only playlist that doesn't
  show up can still be found by pasting its link. Opening a playlist shows up to 200 songs (Save
  imports all of them). Pasting a video link finds exactly that video. Video titles are tidied.
- Lyrics and subtitles need the internet: they're kept for the session, not saved with
  downloaded songs. YouTube's machine translations of automatic captions aren't offered.
- Library tabs show up to 200 songs; History loads 100 at a time ("Show older").
- No way to clear History or remove single entries yet.
- Favorites aren't protected from cache expiry (playlists in use are).
- Changing the cache location clears the old cache instead of moving it.
- Keyboard shortcuts are fixed (listed in Settings → Application).
- Playlists aren't listed in the sidebar (only on the Playlists page).
- Development only so far: `npm run tauri dev` with Python from `services/.venv`.
  Packaging (installer, bundled Python) is Step 19.
- Memory: two Python music services run alongside the app (estimated 60–80 MB each with
  the real YouTube libraries).
