import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { AVAILABLE_MODES, SHUFFLE_MODES, type ShuffleMode } from "./engine";

/**
 * Shuffle settings (Android), kept between runs: the mode shuffle uses, and how Smart and
 * Discovery order songs (used from their phases on).
 */

export type DiscoveryLevel = "low" | "medium" | "high";

/** What makes Smart Shuffle prefer a song (shares of its score; adjustable, these are the start). */
export interface ShuffleWeights {
  taste: number;
  preference: number;
  recency: number;
  artistDiversity: number;
  novelty: number;
  sessionDiversity: number;
}

export interface ShuffleSettings {
  mode: ShuffleMode;
  /** Songs between two by the same artist, when the list allows it. */
  artistSeparation: number;
  /** Songs heard within this many days are played later. */
  avoidRepeatsDays: number;
  discovery: DiscoveryLevel;
  weights: ShuffleWeights;
}

export const DEFAULT_WEIGHTS: ShuffleWeights = {
  taste: 0.25,
  preference: 0.15,
  recency: 0.25,
  artistDiversity: 0.15,
  novelty: 0.1,
  sessionDiversity: 0.1,
};

export const SHUFFLE_DEFAULTS: ShuffleSettings = {
  mode: "classic",
  artistSeparation: 4,
  avoidRepeatsDays: 7,
  discovery: "medium",
  weights: DEFAULT_WEIGHTS,
};

export const SHUFFLE_LIMITS = { artistSeparation: { min: 0, max: 6 }, avoidRepeatsDays: [1, 7, 30] as const };

const SAVE_DELAY_MS = 400;
const finite = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Saved settings made safe value by value; a mode that isn't available yet falls back to Classic. */
export function parseShuffleSettings(raw: unknown): ShuffleSettings {
  if (!raw || typeof raw !== "object") return SHUFFLE_DEFAULTS;
  const r = raw as Record<string, unknown>;
  const w = (r.weights && typeof r.weights === "object" ? r.weights : {}) as Record<string, unknown>;
  const mode = SHUFFLE_MODES.includes(r.mode as ShuffleMode) && AVAILABLE_MODES.has(r.mode as ShuffleMode) ? (r.mode as ShuffleMode) : "classic";
  const { min, max } = SHUFFLE_LIMITS.artistSeparation;
  const days = finite(r.avoidRepeatsDays, SHUFFLE_DEFAULTS.avoidRepeatsDays);
  return {
    mode,
    artistSeparation: Math.min(max, Math.max(min, Math.round(finite(r.artistSeparation, SHUFFLE_DEFAULTS.artistSeparation)))),
    avoidRepeatsDays: (SHUFFLE_LIMITS.avoidRepeatsDays as readonly number[]).includes(days) ? days : SHUFFLE_DEFAULTS.avoidRepeatsDays,
    discovery: r.discovery === "low" || r.discovery === "high" ? r.discovery : "medium",
    weights: Object.fromEntries(
      Object.entries(DEFAULT_WEIGHTS).map(([k, d]) => [k, Math.min(1, Math.max(0, finite(w[k], d)))]),
    ) as unknown as ShuffleWeights,
  };
}

export interface ShuffleSettingsDeps {
  loadSaved(): Promise<unknown>;
  save(settings: ShuffleSettings): Promise<unknown>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createShuffleSettings(deps: ShuffleSettingsDeps) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let state = SHUFFLE_DEFAULTS;
  let saveTimer: unknown = null;
  const listeners = new Set<() => void>();
  const saveNow = () => {
    saveTimer = null;
    void Promise.resolve(deps.save(state)).catch((e) => console.warn("Couldn't save the shuffle settings:", e));
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load() {
      try {
        state = parseShuffleSettings(await deps.loadSaved());
      } catch (e) {
        console.warn("Couldn't read the shuffle settings:", e);
      }
      listeners.forEach((l) => l());
    },
    set(change: Partial<ShuffleSettings>) {
      state = parseShuffleSettings({ ...state, ...change });
      listeners.forEach((l) => l());
      if (saveTimer !== null) clearTimer(saveTimer);
      saveTimer = setTimer(saveNow, SAVE_DELAY_MS);
    },
  };
}

export const shuffleSettings = createShuffleSettings({
  loadSaved: () => invoke("state_get", { key: "shuffle" }),
  save: (settings) => invoke("state_set", { key: "shuffle", value: settings }),
});

export function useShuffleSettings() {
  return useSyncExternalStore(shuffleSettings.subscribe, shuffleSettings.getState);
}

/** What each mode does, for the mode picker. */
export const MODE_INFO: Record<ShuffleMode, { name: string; detail: string }> = {
  classic: { name: "Classic", detail: "A random order: every song once before any plays again." },
  smart: { name: "Smart", detail: "Favours what you like and haven't heard lately, and spaces out artists." },
  discovery: { name: "Discovery", detail: "Smart, with songs you might like mixed in, marked Suggested." },
};
