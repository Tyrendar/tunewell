import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import type { ArtistPage, Release } from "../sources/types";
import { artistApi } from "./artistStore";

export interface FollowedArtist {
  id: string;
  name: string;
  artworkUrl: string | null;
  followedAt: number;
}

/** A release by an artist you follow. */
export interface FollowedRelease extends Release {
  artistId: string;
  artist: string;
  /** When Tunewell first saw it (0: it was already out when you followed the artist). */
  foundAt: number;
}

interface Saved {
  artists: FollowedArtist[];
  /** Release ids already seen, per artist (anything else on their page is new). */
  known: Record<string, string[]>;
  releases: FollowedRelease[];
  checkedAt: number;
  /** When the person last looked at the list ("new" is anything found after this). */
  seenAt: number;
}

export interface FollowState extends Saved {
  loaded: boolean;
  checking: boolean;
  error: string | null;
}

export interface FollowDeps {
  loadSaved(): Promise<unknown>;
  save(saved: Saved): Promise<void>;
  page(id: string): Promise<ArtistPage>;
  now?: () => number;
}

/** Artists are checked for new music when the last check is older than this. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** Releases found by a check stay listed this long, whatever their year. */
const KEEP_FOUND_MS = 90 * 24 * 60 * 60 * 1000;
/** Artist pages fetched at once while checking. */
const AT_ONCE = 3;

const EMPTY: Saved = { artists: [], known: {}, releases: [], checkedAt: 0, seenAt: 0 };

function parseSaved(value: unknown): Saved {
  const v = value as Partial<Saved> | null;
  if (!v || !Array.isArray(v.artists) || !Array.isArray(v.releases) || typeof v.known !== "object" || v.known === null) return EMPTY;
  return { ...EMPTY, ...v } as Saved;
}

const releasesOf = (page: ArtistPage) => [...page.albums, ...page.singles];

/**
 * Releases worth listing: anything found since following (newest first), then what came
 * out this year or last. Sources usually give only the year.
 */
export function listReleases(releases: FollowedRelease[], now: number): FollowedRelease[] {
  const thisYear = new Date(now).getFullYear();
  return releases
    .filter((r) => (r.foundAt > 0 && now - r.foundAt < KEEP_FOUND_MS) || Number(r.year) >= thisYear - 1)
    .sort((a, b) => b.foundAt - a.foundAt || Number(b.year ?? 0) - Number(a.year ?? 0));
}

/** Follows artists and checks their pages for releases that weren't there before. */
export function createFollowStore(deps: FollowDeps) {
  const now = deps.now ?? Date.now;
  let state: FollowState = { ...EMPTY, loaded: false, checking: false, error: null };
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<FollowState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const persist = () => {
    const { artists, known, releases, checkedAt, seenAt } = state;
    deps.save({ artists, known, releases, checkedAt, seenAt }).catch((e) => console.warn("Couldn't save followed artists:", e));
  };

  /** Adds the releases on a page; those not seen before are marked found now (`found`), or as already out. */
  const merge = (page: ArtistPage, found: boolean) => {
    const known = new Set(state.known[page.id] ?? []);
    const at = now();
    const fresh = releasesOf(page)
      .filter((r) => !known.has(r.id))
      .map<FollowedRelease>((r) => ({
        ...r,
        artistRefs: [{ name: page.name, id: page.id }],
        artistId: page.id,
        artist: page.name,
        foundAt: found ? at : 0,
      }));
    fresh.forEach((r) => known.add(r.id));
    const releases = listReleases([...fresh, ...state.releases.filter((r) => !fresh.some((f) => f.id === r.id))], at);
    set({ known: { ...state.known, [page.id]: [...known] }, releases });
    return fresh.length;
  };

  const store = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    load() {
      loading ??= (async () => {
        let saved = EMPTY;
        try {
          saved = parseSaved(await deps.loadSaved());
        } catch {
          // Unreadable: start empty.
        }
        set({ ...saved, releases: listReleases(saved.releases, now()), loaded: true });
      })();
      return loading;
    },

    isFollowing: (id: string) => state.artists.some((a) => a.id === id),

    /** Follows an artist; what's on their page now counts as already out. */
    async follow(page: ArtistPage) {
      await store.load();
      if (store.isFollowing(page.id)) return;
      const artist: FollowedArtist = { id: page.id, name: page.name, artworkUrl: page.artworkUrl, followedAt: now() };
      set({ artists: [artist, ...state.artists] });
      merge(page, false);
      persist();
    },

    async unfollow(id: string) {
      await store.load();
      const known = { ...state.known };
      delete known[id];
      set({ artists: state.artists.filter((a) => a.id !== id), releases: state.releases.filter((r) => r.artistId !== id), known });
      persist();
    },

    /** Looks at every followed artist's page for new releases. Returns how many were found. */
    async check(): Promise<number> {
      await store.load();
      if (state.checking || state.artists.length === 0) return 0;
      set({ checking: true, error: null });
      let found = 0;
      let failed = 0;
      const queue = [...state.artists];
      const worker = async () => {
        for (let a = queue.shift(); a; a = queue.shift()) {
          try {
            const page = await deps.page(a.id);
            // Artists unfollowed meanwhile are skipped.
            if (store.isFollowing(a.id)) found += merge(page, true);
          } catch (e) {
            failed++;
            if (failed === state.artists.length) set({ error: errorMessage(e) });
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      set({ checking: false, checkedAt: failed === state.artists.length ? state.checkedAt : now() });
      persist();
      return found;
    },

    /** Checks if the last check is old. */
    async checkIfDue() {
      await store.load();
      return now() - state.checkedAt > CHECK_EVERY_MS ? store.check() : 0;
    },

    /** The person has seen the list: nothing is "new" any more. */
    markSeen() {
      if (!state.loaded || store.newCount() === 0) return;
      set({ seenAt: now() });
      persist();
    },

    newCount: () => state.releases.filter((r) => r.foundAt > state.seenAt).length,
  };
  return store;
}

export type FollowStore = ReturnType<typeof createFollowStore>;

export const followStore = createFollowStore({
  loadSaved: () => invoke("state_get", { key: "following" }),
  save: (saved) => invoke("state_set", { key: "following", value: saved }),
  page: (id) => artistApi.get(id),
});

export function useFollowing() {
  return useSyncExternalStore(followStore.subscribe, followStore.getState);
}

/** Releases found since the person last looked (for a badge on New releases). */
export function useNewReleaseCount() {
  const s = useFollowing();
  return s.releases.filter((r) => r.foundAt > s.seenAt).length;
}
