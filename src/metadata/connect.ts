import { libraryStore } from "../library/useLibrary";
import { recommendationsStore } from "../recommendations/store";
import { artistKey, artistsOf, trackKey } from "../recommendations/profile";
import { shuffleTaste } from "../queue/shuffle/taste";
import { artistsForYou, genreTaste } from "./discovery";
import { createEnricher, tauriLookups } from "./enricher";
import { metadataSettings } from "./settings";
import { metadataStore } from "./store";

/** Artists and songs looked up, at most (your most listened first). */
const MAX_ARTISTS = 150;
const MAX_TRACKS = 150;
/** Artists you might like, looked up too. */
const MAX_CANDIDATES = 40;
/** After startup, and after listening changes: lookups wait this long (startup and playback first). */
const START_DELAY_MS = 20 * 1000;
const AFTER_LISTENING_MS = 2 * 60 * 1000;
/** Views refresh at most this often while lookups come in. */
const RELOAD_EVERY_MS = 5 * 1000;
/** Recommendations are made again after this many lookups, at most this often. */
const RECS_AFTER_SAVES = 15;
const RECS_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;

let active: ReturnType<typeof createEnricher> | null = null;
/** Songs per artist sent along, to tell artists of the same name apart. */
const TITLES = 5;

/** Looks this artist up next (their page was opened), unless known already. `titles`: some of their songs. */
export function lookUpArtist(name: string, titles: string[] = []) {
  const key = artistKey(name);
  if (active && key) active.lookUpSoon({ key, name, titles: titles.slice(0, TITLES) });
}

/**
 * Android: starts the music info lookups in the background. What's looked up comes from the
 * taste profile: the artists you like most, then your best-loved songs.
 */
export function connectMetadata(): () => void {
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let savedSinceRecs = 0;
  let recsRebuiltAt = Date.now();
  const enricher = (active = createEnricher({
    ...tauriLookups,
    async wanted() {
      await shuffleTaste.refresh();
      const profile = shuffleTaste.profile();
      if (!profile) return { artists: [], tracks: [] };
      // Your songs by each artist (best loved first): proof that MusicBrainz found the right one.
      const titles = new Map<string, string[]>();
      for (const t of profile.tracks) {
        const main = artistsOf(t.signals.track.artistName)[0];
        const list = main ? (titles.get(artistKey(main)) ?? []) : [];
        if (main && list.length < TITLES) titles.set(artistKey(main), [...list, t.signals.track.title]);
      }
      // Then artists you might like (similar to yours): their genres decide whether they're for you.
      const picks = artistsForYou(profile, metadataStore.getState().byKey, metadataStore.tagsOf, genreTaste(profile, metadataStore.tagsOf), {
        limit: MAX_CANDIDATES,
      });
      const artists = [
        ...profile.artists.slice(0, MAX_ARTISTS).map((a) => ({ key: artistKey(a.name), name: a.name, titles: titles.get(artistKey(a.name)) ?? [] })),
        ...picks.map((p) => ({ key: p.key, name: p.name })),
      ];
      const tracks = profile.tracks
        .filter((t) => t.score > 0)
        .slice(0, MAX_TRACKS)
        .flatMap((t) => {
          const artist = artistsOf(t.signals.track.artistName)[0];
          return artist ? [{ key: trackKey(t.signals.track), artist, title: t.signals.track.title }] : [];
        });
      return { artists, tracks };
    },
    settings: metadataSettings.getState,
    keyRejected: () => void metadataSettings.set({ lastfmKeyRejected: true }).catch(() => {}),
    saved: () => {
      // Enough newly known artists: recommendations are made again with them (not too often).
      if (++savedSinceRecs >= RECS_AFTER_SAVES && Date.now() - recsRebuiltAt > RECS_MIN_INTERVAL_MS) {
        savedSinceRecs = 0;
        recsRebuiltAt = Date.now();
        void recommendationsStore.refresh();
      }
      reloadTimer ??= setTimeout(() => {
        reloadTimer = null;
        void metadataStore.reload();
      }, RELOAD_EVERY_MS);
    },
  }));

  let pending: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    pending = null;
    void Promise.all([metadataSettings.load(), metadataStore.load()]).then(() => enricher.run());
  }, START_DELAY_MS);
  // New listening (a play counted, a song saved): new artists may need looking up.
  const stopLibrary = libraryStore.subscribe(() => {
    if (pending) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      void enricher.run();
    }, AFTER_LISTENING_MS);
  });
  // A new Last.fm key, or lookups switched back on: start at once.
  let last = metadataSettings.getState();
  const stopSettings = metadataSettings.subscribe(() => {
    const next = metadataSettings.getState();
    if ((next.lastfmKey !== last.lastfmKey || (next.enabled && !last.enabled)) && next.enabled) void enricher.run();
    if (!next.enabled) enricher.stop();
    last = next;
  });
  return () => {
    active = null;
    enricher.stop();
    stopLibrary();
    stopSettings();
    if (pending) clearTimeout(pending);
    if (reloadTimer) clearTimeout(reloadTimer);
  };
}
