import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { trackKey } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";

/**
 * Chapters (Android): the parts of a long video or episode, as its uploader marked them
 * (YouTube's chapters). Found when a song is fetched to play; kept, so they're there for
 * cached and downloaded songs too.
 */

export interface Chapter {
  startSec: number;
  title: string;
}

/** Only songs at least this long are asked about. */
export const CHAPTERS_MIN_SEC = 8 * 60;
const KEPT = 500;

/** The chapter playing at `positionSec` (its index), or -1 before the first. */
export function chapterAt(chapters: Chapter[], positionSec: number): number {
  let at = -1;
  for (let i = 0; i < chapters.length; i++) if (chapters[i].startSec <= positionSec + 0.25) at = i;
  return at;
}

export interface ChaptersDeps {
  loadSaved(): Promise<unknown>;
  save(all: Record<string, Chapter[]>): Promise<unknown>;
  /** The source's chapters for a song fetched lately: null when not known (not fetched since startup). */
  lookup(track: SourceTrack): Promise<Chapter[] | null>;
}

export function createChapters(deps: ChaptersDeps) {
  let all: Record<string, Chapter[]> = {};
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const store = {
    getState: () => all,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= deps.loadSaved().then(
        (v) => {
          if (v && typeof v === "object") all = v as Record<string, Chapter[]>;
          listeners.forEach((l) => l());
        },
        () => {},
      );
      return loading;
    },
    get: (track: SourceTrack | null): Chapter[] => (track ? all[trackKey(track)] ?? [] : []),
    /** Asks the source about a song that's playing (once known, kept). */
    async find(track: SourceTrack) {
      await store.load();
      const key = trackKey(track);
      if (key in all) return;
      const found = await deps.lookup(track).catch(() => null);
      if (found === null) return; // not fetched (played from the cache): unknown, maybe next time
      all = { ...all, [key]: found };
      const keys = Object.keys(all);
      if (keys.length > KEPT) for (const k of keys.slice(0, keys.length - KEPT)) delete all[k];
      listeners.forEach((l) => l());
      void deps.save(all).catch((e) => console.warn("Couldn't save chapters:", e));
    },
  };
  return store;
}

export const chapters = createChapters({
  loadSaved: () => invoke("state_get", { key: "chapters" }),
  save: (all) => invoke("state_set", { key: "chapters", value: all }),
  async lookup(track) {
    if (track.source !== "youtube") return [];
    const r = await invoke<{ chapters: Chapter[] | null }>("source_browse", { kind: "chapters", params: { source_id: track.sourceId } });
    return Array.isArray(r?.chapters) ? r.chapters : null;
  },
});

export function useChapters(track: SourceTrack | null): Chapter[] {
  useSyncExternalStore(chapters.subscribe, chapters.getState);
  return chapters.get(track);
}
