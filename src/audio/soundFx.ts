import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

/**
 * Sound effects on Android: speed, pitch, reverb and vocal removal (karaoke). They apply to
 * every song until changed, and are kept between runs. The native player does the work
 * (PlayerPlugin "sound": speed and pitch in the player, reverb and vocal removal in
 * SoundFxProcessor.kt); it glides to new settings, so dragging a slider sounds smooth.
 */

export interface SoundFxState {
  /** Playback speed, 1 = normal. */
  speed: number;
  /** Pitch shift in semitones (on top of the speed's, with pitchWithSpeed). */
  pitchSemitones: number;
  /** Pitch follows speed, like a record played slower or faster (slowed, nightcore). */
  pitchWithSpeed: boolean;
  /** Reverb amount, 0..1. */
  reverb: number;
  /** How much of the vocals (the centre of the mix) is removed, 0..1. */
  vocalRemoval: number;
}

export const SOUND_OFF: SoundFxState = { speed: 1, pitchSemitones: 0, pitchWithSpeed: false, reverb: 0, vocalRemoval: 0 };

export const SOUND_LIMITS = {
  speed: { min: 0.5, max: 1.5, step: 0.05 },
  pitchSemitones: { min: -12, max: 12, step: 1 },
};

export interface SoundPreset {
  name: string;
  settings: SoundFxState;
}

export const SOUND_PRESETS: SoundPreset[] = [
  { name: "Off", settings: SOUND_OFF },
  { name: "Slowed + reverb", settings: { ...SOUND_OFF, speed: 0.85, pitchWithSpeed: true, reverb: 0.45 } },
  { name: "Sped up", settings: { ...SOUND_OFF, speed: 1.25, pitchWithSpeed: true } },
  { name: "Karaoke", settings: { ...SOUND_OFF, vocalRemoval: 1 } },
  { name: "Concert hall", settings: { ...SOUND_OFF, reverb: 0.7 } },
];

const SAVE_DELAY_MS = 400;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const round = (v: number, step: number) => Math.round(v / step) * step;

/** Settings made safe (a damaged or older save falls back value by value). */
export function parseSound(raw: unknown): SoundFxState {
  if (!raw || typeof raw !== "object") return SOUND_OFF;
  const r = raw as Record<string, unknown>;
  const { speed, pitchSemitones } = SOUND_LIMITS;
  return {
    speed: clamp(round(finite(r.speed, 1), 0.01), speed.min, speed.max),
    pitchSemitones: clamp(Math.round(finite(r.pitchSemitones, 0)), pitchSemitones.min, pitchSemitones.max),
    pitchWithSpeed: r.pitchWithSpeed === true,
    reverb: clamp(finite(r.reverb, 0), 0, 1),
    vocalRemoval: clamp(finite(r.vocalRemoval, 0), 0, 1),
  };
}

const same = (a: SoundFxState, b: SoundFxState) =>
  Math.abs(a.speed - b.speed) < 0.001 &&
  a.pitchSemitones === b.pitchSemitones &&
  (a.pitchWithSpeed === b.pitchWithSpeed || a.speed === 1) &&
  Math.abs(a.reverb - b.reverb) < 0.005 &&
  Math.abs(a.vocalRemoval - b.vocalRemoval) < 0.005;

/** Anything changes the sound. */
export const isSoundOn = (s: SoundFxState) => !same(s, SOUND_OFF);

/** The preset these settings are, if any. */
export const soundPresetFor = (s: SoundFxState) => SOUND_PRESETS.find((p) => same(p.settings, s))?.name ?? null;

/** Short words for what's on, e.g. "Slowed + reverb" or "0.9× · Reverb · No vocals"; null when off. */
export function describeSound(s: SoundFxState): string | null {
  if (!isSoundOn(s)) return null;
  const preset = soundPresetFor(s);
  if (preset) return preset;
  const parts: string[] = [];
  if (s.speed !== 1) parts.push(`${Number(s.speed.toFixed(2))}×`);
  if (s.pitchSemitones !== 0) parts.push(`${s.pitchSemitones > 0 ? "+" : "−"}${Math.abs(s.pitchSemitones)} st`);
  if (s.reverb > 0) parts.push("Reverb");
  if (s.vocalRemoval > 0) parts.push("No vocals");
  return parts.join(" · ");
}

export interface SoundFxDeps {
  loadSaved(): Promise<unknown>;
  save(state: SoundFxState): Promise<unknown>;
  /** Hands the settings to the player. */
  apply(state: SoundFxState): Promise<unknown> | void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createSoundFx(deps: SoundFxDeps) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let state = SOUND_OFF;
  /** A speed for what's playing now (a show's own speed), over the saved one; never saved. */
  let speedOverride: number | null = null;
  let saveTimer: unknown = null;
  const listeners = new Set<() => void>();

  const apply = () => {
    try {
      const applied = speedOverride === null ? state : { ...state, speed: speedOverride };
      void Promise.resolve(deps.apply(applied)).catch((e) => console.warn("Couldn't apply the sound effects:", e));
    } catch (e) {
      console.warn("Couldn't apply the sound effects:", e);
    }
  };
  const saveNow = () => {
    saveTimer = null;
    void Promise.resolve(deps.save(state)).catch((e) => console.warn("Couldn't save the sound effects:", e));
  };
  const update = (change: Partial<SoundFxState>) => {
    state = parseSound({ ...state, ...change });
    apply();
    listeners.forEach((l) => l());
    if (saveTimer !== null) clearTimer(saveTimer);
    saveTimer = setTimer(saveNow, SAVE_DELAY_MS);
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads the saved settings and hands them to the player (at startup). */
    async load() {
      try {
        state = parseSound(await deps.loadSaved());
      } catch (e) {
        console.warn("Couldn't read the sound effects:", e);
      }
      apply();
      listeners.forEach((l) => l());
    },
    set: update,
    /** The speed for what's playing now, over the saved one (null: the saved one again). */
    overrideSpeed(speed: number | null) {
      if (speed === speedOverride) return;
      speedOverride = speed;
      apply();
      listeners.forEach((l) => l());
    },
    /** The speed playing now (a show's own, or the saved one). */
    speedNow: () => speedOverride ?? state.speed,
    usePreset: (preset: SoundPreset) => update(preset.settings),
    reset: () => update(SOUND_OFF),
    /** Writes any pending change now. */
    flush() {
      if (saveTimer === null) return;
      clearTimer(saveTimer);
      saveNow();
    },
  };
}

export type SoundFx = ReturnType<typeof createSoundFx>;

/** Where the settings go: the native player (set at startup, Android only). */
let output: ((state: SoundFxState) => Promise<unknown>) | null = null;

export const soundFx = createSoundFx({
  loadSaved: () => invoke("state_get", { key: "sound" }),
  save: (state) => invoke("state_set", { key: "sound", value: state }),
  apply: (state) => output?.(state),
});

/** Connects the store to the player and loads the saved settings (once, at startup). */
export function connectSoundFx(to: (state: SoundFxState) => Promise<unknown>) {
  output = to;
  return soundFx.load();
}

export function useSoundFx() {
  return useSyncExternalStore(soundFx.subscribe, soundFx.getState);
}
