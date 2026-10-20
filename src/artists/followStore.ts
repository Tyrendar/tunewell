import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import type { ArtistPage, ChannelPage, ChannelUpload, Release } from "../sources/types";
import { artistApi } from "./artistStore";
import { channelApi } from "./channelApi";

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

/** A channel you follow (podcasts, audiobooks, video essays, ...). */
export interface FollowedChannel {
  id: string;
  name: string;
  artworkUrl: string | null;
  followedAt: number;
}

/** An upload of a channel you follow. */
export type FollowedUpload = ChannelUpload & {
  channelId: string;
  /** When Tunewell first saw it (0: it was already up when you followed the channel). */
  foundAt: number;
};

interface Saved {
  artists: FollowedArtist[];
  /** Release ids already seen, per artist (anything else on their page is new). */
  known: Record<string, string[]>;
  releases: FollowedRelease[];
  channels: FollowedChannel[];
  /** Upload ids already seen, per channel, newest first. */
  knownUploads: Record<string, string[]>;
  uploads: FollowedUpload[];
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
  channel(id: string): Promise<ChannelPage>;
  now?: () => number;
}

/** Artists are checked for new music when the last check is older than this. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** Releases found by a check stay listed this long, whatever their year. */
const KEEP_FOUND_MS = 90 * 24 * 60 * 60 * 1000;
/** Uploads published this recently are listed even if they were already up when you followed. */
const RECENT_UPLOAD_MS = 30 * 24 * 60 * 60 * 1000;
/** Uploads listed at most, and upload ids remembered per channel (channel pages show the latest 30). */
const MAX_UPLOADS = 100;
const MAX_KNOWN_UPLOADS = 200;
/** Pages fetched at once while checking. */
const AT_ONCE = 3;

const EMPTY: Saved = { artists: [], known: {}, releases: [], channels: [], knownUploads: {}, uploads: [], checkedAt: 0, seenAt: 0 };

function parseSaved(value: unknown): Saved {
  const v = value as Partial<Saved> | null;
  if (!v || !Array.isArray(v.artists) || !Array.isArray(v.releases) || typeof v.known !== "object" || v.known === null) return EMPTY;
  const saved = { ...EMPTY, ...v } as Saved;
  // Saved before channels existed, or damaged: no channels.
  if (!Array.isArray(saved.channels) || !Array.isArray(saved.uploads) || typeof saved.knownUploads !== "object" || !saved.knownUploads) {
    return { ...saved, channels: [], uploads: [], knownUploads: {} };
  }
  return saved;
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

/** Uploads worth listing: anything found since following, then what went up in the last month; newest first. */
export function listUploads(uploads: FollowedUpload[], now: number): FollowedUpload[] {
  return uploads
    .filter((u) => (u.foundAt > 0 && now - u.foundAt < KEEP_FOUND_MS) || (u.publishedAt !== null && now - u.publishedAt < RECENT_UPLOAD_MS))
    .sort((a, b) => b.foundAt - a.foundAt || (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, MAX_UPLOADS);
}

/** Follows artists and channels, and checks their pages for releases and uploads that weren't there before. */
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
    const { artists, known, releases, channels, knownUploads, uploads, checkedAt, seenAt } = state;
    deps
      .save({ artists, known, releases, channels, knownUploads, uploads, checkedAt, seenAt })
      .catch((e) => console.warn("Couldn't save followed artists and channels:", e));
  };

  /** Adds the releases on a page; those not seen before are marked found now (`found`), or as already out. */
  const merge = (page: ArtistPage, found: boolean) => {
    const known = new Set(state.known[page.id] ?? []);
    // Nothing seen yet (the page was empty when followed, e.g. not reachable from that
    // network): this is the first real look, so what's there is already out, not new.
    found &&= known.size > 0;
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
    return found ? fresh.length : 0;
  };

  /** Adds a channel's uploads; those not seen before are marked found now (`found`), or as already up. */
  const mergeUploads = (page: ChannelPage, found: boolean) => {
    const known = state.knownUploads[page.id] ?? [];
    const seen = new Set(known);
    found &&= known.length > 0; // nothing seen yet: a first look, not new uploads
    const at = now();
    const fresh = page.uploads
      .filter((u) => !seen.has(u.sourceId))
      .map<FollowedUpload>((u) => ({ ...u, channelId: page.id, foundAt: found ? at : 0 }));
    const ids = [...fresh.map((u) => u.sourceId), ...known].slice(0, MAX_KNOWN_UPLOADS);
    const uploads = listUploads([...fresh, ...state.uploads.filter((u) => !fresh.some((f) => f.sourceId === u.sourceId))], at);
    set({ knownUploads: { ...state.knownUploads, [page.id]: ids }, uploads });
    return found ? fresh.length : 0;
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
        set({ ...saved, releases: listReleases(saved.releases, now()), uploads: listUploads(saved.uploads, now()), loaded: true });
      })();
      return loading;
    },

    isFollowing: (id: string) => state.artists.some((a) => a.id === id),
    isFollowingChannel: (id: string) => state.channels.some((c) => c.id === id),

    /** Follows a channel; its uploads now count as already up. */
    async followChannel(page: ChannelPage) {
      await store.load();
      if (store.isFollowingChannel(page.id)) return;
      const channel: FollowedChannel = { id: page.id, name: page.name, artworkUrl: page.artworkUrl, followedAt: now() };
      set({ channels: [channel, ...state.channels] });
      mergeUploads(page, false);
      persist();
    },

    async unfollowChannel(id: string) {
      await store.load();
      const knownUploads = { ...state.knownUploads };
      delete knownUploads[id];
      set({ channels: state.channels.filter((c) => c.id !== id), uploads: state.uploads.filter((u) => u.channelId !== id), knownUploads });
      persist();
    },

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

    /** Looks at every followed artist's and channel's page for new music and uploads. Returns how many were found. */
    async check(): Promise<number> {
      await store.load();
      const total = state.artists.length + state.channels.length;
      if (state.checking || total === 0) return 0;
      set({ checking: true, error: null });
      let found = 0;
      let failed = 0;
      // Artists and channels unfollowed meanwhile are skipped.
      const queue: (() => Promise<void>)[] = [
        ...state.artists.map((a) => async () => {
          const page = await deps.page(a.id);
          if (store.isFollowing(a.id)) found += merge(page, true);
        }),
        ...state.channels.map((c) => async () => {
          const page = await deps.channel(c.id);
          if (store.isFollowingChannel(c.id)) found += mergeUploads(page, true);
        }),
      ];
      const worker = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          try {
            await job();
          } catch (e) {
            failed++;
            if (failed === total) set({ error: errorMessage(e) });
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      set({ checking: false, checkedAt: failed === total ? state.checkedAt : now() });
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

    newCount: () => countNew(state),
  };
  return store;
}

export type FollowStore = ReturnType<typeof createFollowStore>;

export const followStore = createFollowStore({
  loadSaved: () => invoke("state_get", { key: "following" }),
  save: (saved) => invoke("state_set", { key: "following", value: saved }),
  page: (id) => artistApi.get(id),
  channel: (id) => channelApi.get(id),
});

/** Releases and uploads found since the person last looked. */
function countNew(s: Saved): number {
  return s.releases.filter((r) => r.foundAt > s.seenAt).length + s.uploads.filter((u) => u.foundAt > s.seenAt).length;
}

export function useFollowing() {
  return useSyncExternalStore(followStore.subscribe, followStore.getState);
}

/** Releases and uploads found since the person last looked (for a badge on New releases). */
export function useNewReleaseCount() {
  return countNew(useFollowing());
}
