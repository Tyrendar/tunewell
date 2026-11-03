import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { platform } from "../platform";

/**
 * What you played lately besides your own playlists (Android): albums and playlists on the
 * source, podcasts, generated mixes, artists and channels, and Favorites. Home lists them
 * with your playlists (which keep when they were played themselves), most recent first.
 */
export type RecentItem =
  | { kind: "collection"; id: string; collection: "playlist" | "album"; title: string; artworkUrls: string[]; playedAt: number }
  | { kind: "mix"; id: string; title: string; artworkUrls: string[]; playedAt: number }
  | { kind: "artist"; id: string; title: string; artworkUrls: string[]; playedAt: number }
  | { kind: "channel"; id: string; title: string; artworkUrls: string[]; playedAt: number }
  | { kind: "favorites"; id: "favorites"; title: string; artworkUrls: string[]; playedAt: number };

/** What a view says it's playing: its kind and id, title and artwork (the time is added). */
type WithoutTime<T> = T extends unknown ? Omit<T, "playedAt"> : never;
export type Played = WithoutTime<RecentItem>;

/** Kept at most. */
export const KEPT = 30;

export interface RecentlyPlayedDeps {
  loadSaved(): Promise<unknown>;
  save(items: RecentItem[]): Promise<void>;
  now?: () => number;
  /** Off: nothing is recorded (the desktop app keeps its Home as it was). */
  enabled?: boolean;
}

const KINDS = new Set(["collection", "mix", "artist", "channel", "favorites"]);

function parse(value: unknown): RecentItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is RecentItem =>
      !!v && KINDS.has(v.kind) && typeof v.id === "string" && typeof v.title === "string" && typeof v.playedAt === "number" && Array.isArray(v.artworkUrls),
  );
}

export function createRecentlyPlayed(deps: RecentlyPlayedDeps) {
  const now = deps.now ?? Date.now;
  let items: RecentItem[] = [];
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: RecentItem[]) => {
    items = next;
    listeners.forEach((l) => l());
  };
  const same = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind === b.kind && a.id === b.id;

  const store = {
    getState: () => items,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      if (deps.enabled === false) return Promise.resolve();
      loading ??= deps.loadSaved().then(
        (v) => set(parse(v).sort((a, b) => b.playedAt - a.playedAt).slice(0, KEPT)),
        () => set([]),
      );
      return loading;
    },
    /** Something started playing from a page: it moves to the front. */
    async played(what: Played) {
      if (deps.enabled === false) return;
      await store.load();
      const item = { ...what, artworkUrls: what.artworkUrls.filter(Boolean).slice(0, 4), playedAt: now() } as RecentItem;
      set([item, ...items.filter((i) => !same(i, item))].slice(0, KEPT));
      await deps.save(items).catch((e) => console.warn("Couldn't save what was played lately:", e));
    },
    /** Gone (a mix no longer made, say): off the list. */
    async forget(kind: RecentItem["kind"], id: string) {
      await store.load();
      if (!items.some((i) => same(i, { kind, id }))) return;
      set(items.filter((i) => !same(i, { kind, id })));
      await deps.save(items).catch(() => {});
    },
  };
  return store;
}

export const recentlyPlayed = createRecentlyPlayed({
  loadSaved: () => invoke("state_get", { key: "recent_played" }),
  save: (items) => invoke("state_set", { key: "recent_played", value: items }),
  enabled: platform.isAndroid,
});

export function useRecentlyPlayed() {
  return useSyncExternalStore(recentlyPlayed.subscribe, recentlyPlayed.getState);
}

/** The artwork of a list of songs, for a cover mosaic: up to four different ones. */
export function coverOf(tracks: { artworkUrl: string | null }[]): string[] {
  return [...new Set(tracks.map((t) => t.artworkUrl).filter((u): u is string => !!u))].slice(0, 4);
}
