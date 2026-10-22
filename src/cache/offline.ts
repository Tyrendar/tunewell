import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import type { SourceTrack } from "../sources";

/** The background download queue (services/tunewell_source/stream.py, _DownloadQueue). */
export interface DownloadQueueStatus {
  pending: number;
  done: number;
  failed: number;
}

/** A playlist (by id) or Favorites. */
export type OfflineCollection = number | "favorites";

/** Playlists (and Favorites) kept downloaded: their songs, including ones added later. */
export interface KeptOffline {
  favorites: boolean;
  playlistIds: number[];
}

/** What removing songs from the cache did (mirrors Rust CacheRemoval). */
export interface CacheRemoval {
  removed: number;
  freedBytes: number;
  /** Songs left alone: another downloaded playlist (or Favorites) keeps them. */
  kept: { source: string; sourceId: string; title: string; by: string[] }[];
}

export interface OfflineState {
  /** Songs available offline (cached), as `<source>-<id>` keys. */
  downloaded: ReadonlySet<string>;
  kept: KeptOffline;
  /** Songs asked to be downloaded (since the queue last emptied). */
  requested: ReadonlySet<string>;
  queue: DownloadQueueStatus;
}

export const offlineKey = (t: Pick<SourceTrack, "source" | "sourceId">) => `${t.source}-${t.sourceId}`;

export const isKept = (kept: KeptOffline, c: OfflineCollection) => (c === "favorites" ? kept.favorites : kept.playlistIds.includes(c));
const playlistIdOf = (c: OfflineCollection) => (c === "favorites" ? null : c);

const POLL_MS = 2000;

/**
 * Which songs are downloaded, and downloading more (e.g. a whole playlist) for offline
 * listening. Downloads run in the music service, one at a time and only while playback
 * doesn't need the network; this follows their progress while any are queued.
 */
class OfflineStore {
  private state: OfflineState = {
    downloaded: new Set(),
    kept: { favorites: false, playlistIds: [] },
    requested: new Set(),
    queue: { pending: 0, done: 0, failed: 0 },
  };
  private listeners = new Set<() => void>();
  private poll: ReturnType<typeof setInterval> | undefined;

  getState = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Re-reads which songs are downloaded (after playing or downloading, clearing the cache...). */
  refresh = async () => {
    try {
      const keys = await invoke<string[]>("cache_downloaded");
      this.set({ downloaded: new Set(keys) });
    } catch (e) {
      console.warn("Couldn't read the downloaded songs:", e);
    }
  };

  /** Reads which playlists are kept downloaded. */
  loadKept = async () => {
    try {
      this.set({ kept: await invoke<KeptOffline>("offline_kept") });
    } catch (e) {
      console.warn("Couldn't read the playlists kept offline:", e);
    }
  };

  /**
   * Keeps a playlist (or Favorites) downloaded: its songs are downloaded now, and any song
   * added to it later too. `tracks`: its songs, to show their progress.
   */
  keep = async (collection: OfflineCollection, tracks: SourceTrack[]) => {
    const kept = await invoke<KeptOffline>("offline_keep", { playlistId: playlistIdOf(collection) });
    const requested = new Set(this.state.requested);
    tracks.forEach((t) => requested.add(offlineKey(t)));
    this.set({ kept, requested });
    this.watch();
  };

  /** Stops downloading a playlist (or Favorites): what's downloaded stays, nothing more comes. */
  stop = async (collection: OfflineCollection) => {
    const kept = await invoke<KeptOffline>("offline_stop", { playlistId: playlistIdOf(collection) });
    this.set({ kept, requested: new Set() });
    this.watch();
  };

  /** Downloads what the kept playlists are missing (at startup, or when one is opened). */
  sync = async () => {
    await invoke("offline_sync");
    this.watch();
  };

  /** Stops keeping a playlist (or Favorites) downloaded and removes its songs from the cache. */
  removeCollection = async (collection: OfflineCollection): Promise<CacheRemoval> => {
    const removal = await invoke<CacheRemoval>("cache_remove_collection", { playlistId: playlistIdOf(collection) });
    await Promise.all([this.loadKept(), this.refresh()]);
    this.watch();
    return removal;
  };

  /** Removes songs from the cache (those a downloaded playlist keeps stay). */
  removeSongs = async (tracks: Pick<SourceTrack, "source" | "sourceId">[]): Promise<CacheRemoval> => {
    const removal = await invoke<CacheRemoval>("cache_remove_tracks", {
      songs: tracks.map((t) => ({ source: t.source, sourceId: t.sourceId })),
    });
    await this.refresh();
    return removal;
  };

  /** Queues songs for offline listening (those already downloaded are skipped). */
  download = async (tracks: SourceTrack[]) => {
    const queue = await invoke<DownloadQueueStatus>("cache_download", { tracks });
    const requested = new Set(this.state.requested);
    tracks.forEach((t) => requested.add(offlineKey(t)));
    this.set({ queue, requested });
    this.watch();
  };

  /** Stops downloading (songs already downloaded stay). */
  cancel = async () => {
    const queue = await invoke<DownloadQueueStatus>("cache_downloads", { action: "cancel" });
    clearInterval(this.poll);
    this.poll = undefined;
    this.set({ queue, requested: new Set() });
    await this.refresh();
  };

  /** Follows the download queue's progress until it's empty. */
  watch() {
    if (this.poll) return;
    this.poll = setInterval(() => void this.update(), POLL_MS);
  }

  private async update() {
    try {
      const queue = await invoke<DownloadQueueStatus>("cache_downloads", { action: "status" });
      await this.refresh();
      if (queue.pending === 0) {
        clearInterval(this.poll);
        this.poll = undefined;
        this.set({ queue, requested: new Set() });
      } else {
        this.set({ queue });
      }
    } catch (e) {
      console.warn("Couldn't follow the downloads:", e);
    }
  }

  private set(patch: Partial<OfflineState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
}

export const offline = new OfflineStore();

export function useOffline() {
  return useSyncExternalStore(offline.subscribe, offline.getState);
}
