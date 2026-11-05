import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { trackKey } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";

/**
 * Episodes (Android): podcast episodes and anything else long (talks, audiobooks, mixes) carry
 * on where you left off, and are marked played once heard to the end.
 */

/** Long enough to be an episode: it resumes, and gets played marks. */
export const EPISODE_MIN_SEC = 15 * 60;
/** Played: heard to within this of the end. */
const DONE_LEFT_SEC = 60;
/** Resumed this much before where you stopped (to pick up the thread). */
const REWIND_SEC = 5;
/** Under this far in, it starts from the beginning. */
const MIN_RESUME_SEC = 30;
/** Episodes whose progress is kept. */
const KEPT = 2000;

export interface Progress {
  /** Where you were (s), and how long it is (s). */
  pos: number;
  dur: number;
  /** When it was last played or marked. */
  at: number;
  done: boolean;
}

const durationOf = (track: SourceTrack) => (track.durationMs ?? 0) / 1000;
export const isEpisode = (track: SourceTrack, durationSec = durationOf(track)) => durationSec >= EPISODE_MIN_SEC;

export interface EpisodesDeps {
  loadSaved(): Promise<unknown>;
  save(all: Record<string, Progress>): Promise<unknown>;
  now?: () => number;
}

export function createEpisodes(deps: EpisodesDeps) {
  const now = deps.now ?? Date.now;
  let all: Record<string, Progress> = {};
  let loading: Promise<void> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const changed = () => {
    all = { ...all };
    listeners.forEach((l) => l());
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEPT);
      void deps.save(Object.fromEntries(kept)).catch((e) => console.warn("Couldn't save where you are in episodes:", e));
    }, 3000);
  };

  const store = {
    getState: () => all,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= deps.loadSaved().then(
        (v) => {
          if (v && typeof v === "object") all = v as Record<string, Progress>;
          listeners.forEach((l) => l());
        },
        () => {},
      );
      return loading;
    },
    get: (track: SourceTrack): Progress | null => all[trackKey(track)] ?? null,
    /** Where it's got to while playing (`dur`: as the player knows it). */
    update(track: SourceTrack, pos: number, dur: number) {
      if (!isEpisode(track, dur) || !(pos >= 0)) return;
      const prev = all[trackKey(track)];
      const done = (dur > 0 && pos >= dur - DONE_LEFT_SEC) || (prev?.done === true && pos < MIN_RESUME_SEC);
      all[trackKey(track)] = { pos: done ? 0 : pos, dur, at: now(), done };
      changed();
    },
    /** Marked played (or not) by hand. */
    mark(track: SourceTrack, done: boolean) {
      all[trackKey(track)] = { pos: 0, dur: all[trackKey(track)]?.dur ?? durationOf(track), at: now(), done };
      changed();
    },
    /** Where it starts: where you stopped (a little before), or the beginning. */
    resumeAt(track: SourceTrack): number {
      const p = all[trackKey(track)];
      if (!p || p.done || p.pos < MIN_RESUME_SEC) return 0;
      return Math.max(0, p.pos - REWIND_SEC);
    },
    /** "Played", "12 min left", or nothing (not started). */
    label(track: SourceTrack): string | null {
      const p = all[trackKey(track)];
      if (!p) return null;
      if (p.done) return "Played";
      if (p.pos < MIN_RESUME_SEC || !(p.dur > 0)) return null;
      return `${Math.max(1, Math.ceil((p.dur - p.pos) / 60))} min left`;
    },
  };
  return store;
}

export const episodes = createEpisodes({
  loadSaved: () => invoke("state_get", { key: "episodes" }),
  save: (all) => invoke("state_set", { key: "episodes", value: all }),
});

export function useEpisodes() {
  return useSyncExternalStore(episodes.subscribe, episodes.getState);
}

/** How often (s of playing) where an episode has got to is noted. */
const NOTE_EVERY_SEC = 10;

/**
 * Notes where episodes have got to as they play, and as they're left (another song, a pause),
 * and has them start where you stopped.
 */
export function connectEpisodes(
  player: {
    getState(): { track: SourceTrack | null; positionSec: number; durationSec: number; status: string; playId: number };
    subscribe(listener: () => void): () => void;
    startAt: ((track: SourceTrack) => number) | null;
  },
  store = episodes,
) {
  let playId = -1;
  let track: SourceTrack | null = null;
  let lastNoted = -Infinity;
  let last = { pos: 0, dur: 0 };
  player.startAt = (t) => store.resumeAt(t);
  void store.load();

  const stop = player.subscribe(() => {
    const s = player.getState();
    if (s.playId !== playId) {
      // Another song (or the same one again): note where the last one was left.
      if (track && last.dur > 0) store.update(track, last.pos, last.dur);
      playId = s.playId;
      track = s.track;
      lastNoted = -Infinity;
    }
    if (!track || !(s.durationSec > 0) || !isEpisode(track, s.durationSec)) return;
    if (s.status === "loading") return;
    last = { pos: s.positionSec, dur: s.durationSec };
    // Playing: every few seconds, and at the end. Paused or stopped: where it is now.
    const moved = Math.abs(s.positionSec - lastNoted);
    const due = s.status === "playing" ? moved >= NOTE_EVERY_SEC || s.positionSec >= s.durationSec - 1 : moved >= 1;
    if (!due) return;
    lastNoted = s.positionSec;
    store.update(track, s.positionSec, s.durationSec);
  });
  return () => {
    stop();
    player.startAt = null;
  };
}
