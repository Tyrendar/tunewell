import { invoke } from "@tauri-apps/api/core";
import { artistKey, artistsOf } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";
import { metadataSettings } from "./settings";

/**
 * Songs listeners of a song also play (Android, with a Last.fm key): Last.fm's similar tracks
 * (from what millions of people play), found on the music source so they can be played.
 *
 * Finding a song costs a search, so only a few are looked for each time, and what was found
 * (or not found) is kept: the same song is never searched for twice.
 */

/** Similar songs taken per song you love, and new searches per round at most. */
export const PER_SEED = 5;
export const SEARCHES_PER_ROUND = 12;
const KEPT = 800;

export interface CrowdDeps {
  similar(artist: string, title: string, lastfmKey: string): Promise<{ tracks: { artist: string; title: string; match: number }[] }>;
  search(query: string): Promise<SourceTrack[]>;
  lastfmKey(): string | null;
  /** Settings read (the key may not be known right after startup). */
  ready?(): Promise<void>;
  load(): Promise<unknown>;
  save(found: Record<string, SourceTrack | null>): Promise<unknown>;
}

const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[([].*?[)\]]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const songKey = (artist: string, title: string) => `${artistKey(artist)}\n${titleKey(title)}`;

/** The search result that is this song: by the artist, with the title (extras aside). */
export function sameSong(found: SourceTrack, artist: string, title: string): boolean {
  const byArtist = artistsOf(found.artist).some((a) => artistKey(a) === artistKey(artist)) || found.artistRefs?.some((r) => artistKey(r.name) === artistKey(artist));
  const a = titleKey(found.title);
  const b = titleKey(title);
  return !!byArtist && a.length > 0 && b.length > 0 && (a === b || a.startsWith(b) || b.startsWith(a));
}

export function createCrowd(deps: CrowdDeps) {
  let found: Record<string, SourceTrack | null> = {};
  let loaded: Promise<void> | null = null;
  const load = () =>
    (loaded ??= deps
      .load()
      .then((saved) => {
        if (saved && typeof saved === "object") found = saved as Record<string, SourceTrack | null>;
      })
      .catch(() => {}));

  return {
    /** For each song you love, songs its listeners also play, as playable tracks (none without a key). */
    async songsLike(seeds: SourceTrack[]): Promise<{ seed: SourceTrack; tracks: SourceTrack[] }[]> {
      await deps.ready?.();
      const key = deps.lastfmKey();
      if (!key) return [];
      await load();
      let searches = SEARCHES_PER_ROUND;
      let changed = false;
      const out: { seed: SourceTrack; tracks: SourceTrack[] }[] = [];
      for (const seed of seeds) {
        const seedArtist = artistsOf(seed.artist)[0];
        if (!seedArtist) continue;
        let similar: { artist: string; title: string; match: number }[];
        try {
          similar = (await deps.similar(seedArtist, seed.title, key)).tracks;
        } catch {
          continue; // one song's lookup failing leaves the others
        }
        const tracks: SourceTrack[] = [];
        for (const s of similar.filter((t) => artistKey(t.artist) !== artistKey(seedArtist)).slice(0, PER_SEED)) {
          const k = songKey(s.artist, s.title);
          if (!(k in found)) {
            if (searches <= 0) continue;
            searches--;
            try {
              found[k] = (await deps.search(`${s.artist} ${s.title}`)).find((r) => sameSong(r, s.artist, s.title)) ?? null;
              changed = true;
            } catch {
              continue; // not kept: tried again next time
            }
          }
          const track = found[k];
          if (track) tracks.push(track);
        }
        if (tracks.length > 0) out.push({ seed, tracks });
      }
      if (changed) {
        const keys = Object.keys(found);
        if (keys.length > KEPT) for (const k of keys.slice(0, keys.length - KEPT)) delete found[k];
        void deps.save(found).catch(() => {});
      }
      return out;
    },
  };
}

export const crowd = createCrowd({
  similar: (artist, title, lastfmKey) =>
    invoke("metadata_lookup", { kind: "similar_tracks", params: { artist, title, lastfm_key: lastfmKey } }),
  search: (query) => invoke<SourceTrack[]>("source_search", { query }),
  lastfmKey: () => {
    const s = metadataSettings.getState();
    return s.lastfmKey && !s.lastfmKeyRejected ? s.lastfmKey : null;
  },
  ready: () => metadataSettings.load(),
  load: () => invoke("state_get", { key: "crowd" }),
  save: (found) => invoke("state_set", { key: "crowd", value: found }),
});
