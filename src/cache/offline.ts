import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import type { SourceTrack } from "../sources";

/** The background download queue (services/tunewell_source/stream.py, _DownloadQueue). */
export interface DownloadQueueStatus {
  pending: number;
  done: number;
  failed: number;
}

export interface OfflineState {
  /** Songs available offline, as `<source>-<id>` keys. */
  downloaded: ReadonlySet<string>;
  /** Songs asked to be downloaded (since the queue last emptied). */
  requested: ReadonlySet<string>;
  queue: DownloadQueueStatus;
}

export const offlineKey = (t: Pick<SourceTrack, "source" | "sourceId">) => `${t.source}-${t.sourceId}`;

const POLL_MS = 2000;

/**
 * Which songs are downloaded, and downloading more (e.g. a whole playlist) for offline
 * listening. Downloads run in the music service, one at a time and only while playback
 * doesn't need the network; this follows their progress while any are queued.
 */
class OfflineStore {
  private state: OfflineState = { downloaded: new Set(), requested: new Set(), queue: { pending: 0, done: 0, failed: 0 } };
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

  /** Queues songs for offline listening (those already downloaded are skipped). */
  download = async (tracks: SourceTrack[]) => {
    const queue = await invoke<DownloadQueueStatus>("cache_download", { tracks });
    const requested = new Set(this.state.requested);
    tracks.forEach((t) => requested.add(offlineKey(t)));
    this.set({ queue, requested });
    this.follow();
  };

  /** Stops downloading (songs already downloaded stay). */
  cancel = async () => {
    const queue = await invoke<DownloadQueueStatus>("cache_downloads", { action: "cancel" });
    this.set({ queue, requested: new Set() });
    await this.refresh();
  };

  private follow() {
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
