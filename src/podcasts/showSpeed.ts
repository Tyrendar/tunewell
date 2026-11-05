import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { soundFx } from "../audio/soundFx";
import { artistsOf } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";
import { isEpisode } from "./episodes";

/**
 * Speed per show (Android): an episode plays at the speed last chosen for its show (a talk at
 * 1.5×, a story at 1×; 1× until one is chosen, whatever Sound effects' speed is, as that's
 * for music); everything else at the speed set in Sound effects.
 */

/** The speeds offered for episodes, in the order the speed button goes through them. */
export const EPISODE_SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.75];

/** Which show an episode belongs to: its show (album) or channel. */
export const showKeyOf = (track: SourceTrack) => (track.album || artistsOf(track.artist)[0] || "").trim().toLowerCase();

export interface ShowSpeedsDeps {
  loadSaved(): Promise<unknown>;
  save(all: Record<string, number>): Promise<unknown>;
  apply(speed: number | null): void;
}

export function createShowSpeeds(deps: ShowSpeedsDeps) {
  let all: Record<string, number> = {};
  let current: SourceTrack | null = null;
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const applyFor = (track: SourceTrack | null, durationSec?: number) => {
    if (!track || !isEpisode(track, durationSec)) return deps.apply(null);
    deps.apply(all[showKeyOf(track)] ?? 1);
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
          if (v && typeof v === "object") all = v as Record<string, number>;
          applyFor(current);
          listeners.forEach((l) => l());
        },
        () => {},
      );
      return loading;
    },
    /** A song started: an episode gets its show's speed. */
    playing(track: SourceTrack | null, durationSec?: number) {
      current = track;
      applyFor(track, durationSec);
    },
    /** The speed for this episode's show, from now on (1: normal, forgotten). */
    set(track: SourceTrack, speed: number) {
      const key = showKeyOf(track);
      if (!key) return;
      all = { ...all };
      if (speed === 1) delete all[key];
      else all[key] = speed;
      deps.apply(speed);
      listeners.forEach((l) => l());
      void deps.save(all).catch((e) => console.warn("Couldn't save the show's speed:", e));
    },
  };
  return store;
}

export const showSpeeds = createShowSpeeds({
  loadSaved: () => invoke("state_get", { key: "show_speeds" }),
  save: (all) => invoke("state_set", { key: "show_speeds", value: all }),
  apply: (speed) => soundFx.overrideSpeed(speed),
});

export function useShowSpeeds() {
  return useSyncExternalStore(showSpeeds.subscribe, showSpeeds.getState);
}
