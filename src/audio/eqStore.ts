import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { audioFx } from "./audioFx";
import { FX_OFF, type FxConfig } from "./dspEngine";
import { bandProblems, clampBand, LIMITS, maxBoostDb, type Band } from "./eq";
import { FLAT, GRAPHIC_FREQS, GRAPHIC_RANGE, graphicBands } from "./eqPresets";

/**
 * The equalizer settings: a simple one (ten sliders and presets) and an advanced one
 * (parametric bands, per channel, like Peace / Equalizer APO). One of them is in use at a
 * time; both are kept, so switching back finds the other as it was left.
 *
 * Changes reach the audio engine at once (it glides to them, so dragging sounds smooth)
 * and are saved shortly after.
 */

export type EqMode = "simple" | "advanced";

export interface AdvancedPreset {
  name: string;
  preampDb: number;
  bands: Band[];
}

export interface EqState {
  enabled: boolean;
  mode: EqMode;
  /** Simple EQ: dB per band (GRAPHIC_FREQS). */
  gains: number[];
  /** Advanced EQ. */
  preampDb: number;
  bands: Band[];
  /** Saved advanced settings, by name. */
  presets: AdvancedPreset[];
}

export const EQ_DEFAULTS: EqState = { enabled: false, mode: "simple", gains: FLAT, preampDb: 0, bands: [], presets: [] };

/** Peaks are kept this far under full scale (dB). */
const CEILING_DB = -1;
const SAVE_DELAY_MS = 400;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const parseBands = (v: unknown): Band[] =>
  Array.isArray(v) ? v.filter((b) => bandProblems(b).length === 0).slice(0, LIMITS.bands).map((b: Band) => clampBand(b)) : [];

const finite = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Saved settings, made safe (a damaged or older save falls back value by value). */
export function parseEq(raw: unknown): EqState {
  if (!raw || typeof raw !== "object") return EQ_DEFAULTS;
  const r = raw as Record<string, unknown>;
  const gains = Array.isArray(r.gains) ? r.gains : [];
  return {
    enabled: r.enabled === true,
    mode: r.mode === "advanced" ? "advanced" : "simple",
    gains: GRAPHIC_FREQS.map((_, i) => clamp(finite(gains[i], 0), -GRAPHIC_RANGE, GRAPHIC_RANGE)),
    preampDb: clamp(finite(r.preampDb, 0), LIMITS.preampDb.min, LIMITS.preampDb.max),
    bands: parseBands(r.bands),
    presets: Array.isArray(r.presets)
      ? r.presets
          .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && typeof (p as AdvancedPreset).name === "string")
          .map((p) => ({
            name: String(p.name),
            preampDb: clamp(finite(p.preampDb, 0), LIMITS.preampDb.min, LIMITS.preampDb.max),
            bands: parseBands(p.bands),
          }))
      : [],
  };
}

/** The preamp that keeps the simple EQ's boosts from clipping (it has no preamp of its own). */
export const simplePreampDb = (gains: number[]) => -maxBoostDb(graphicBands(gains), 0);

/** What the audio engine is told for these settings. */
export function fxConfigFor(s: EqState): FxConfig {
  if (!s.enabled) return FX_OFF;
  const simple = s.mode === "simple";
  return {
    eqEnabled: true,
    preampDb: simple ? simplePreampDb(s.gains) : s.preampDb,
    bands: simple ? graphicBands(s.gains) : s.bands,
    gainDb: 0,
    // Boosts can push peaks past full scale: the limiter catches them instead of clipping.
    limiter: true,
    ceilingDb: CEILING_DB,
  };
}

export interface EqStoreDeps {
  loadSaved(): Promise<unknown>;
  save(state: EqState): Promise<unknown>;
  apply(config: FxConfig): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export function createEqStore(deps: EqStoreDeps) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let state: EqState = EQ_DEFAULTS;
  /** Changed before the save was read: the change wins. */
  let touched = false;
  let loading: Promise<void> | null = null;
  let saveTimer: unknown = null;
  const listeners = new Set<() => void>();

  const saveNow = () => {
    saveTimer = null;
    void Promise.resolve(deps.save(state)).catch((e) => console.warn("Couldn't save the equalizer:", e));
  };

  const update = (change: Partial<EqState>) => {
    touched = true;
    state = { ...state, ...change };
    deps.apply(fxConfigFor(state));
    listeners.forEach((l) => l());
    if (saveTimer !== null) clearTimer(saveTimer);
    saveTimer = setTimer(saveNow, SAVE_DELAY_MS);
  };

  const bandsWith = (bands: Band[]) => ({ bands: bands.slice(0, LIMITS.bands).map(clampBand) });

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** The saved settings, once (also sends them to the audio engine). */
    load() {
      loading ??= Promise.resolve()
        .then(deps.loadSaved)
        .then(
          (raw) => {
            if (!touched) state = parseEq(raw);
          },
          (e) => console.warn("Couldn't read the equalizer settings:", e),
        )
        .finally(() => {
          deps.apply(fxConfigFor(state));
          listeners.forEach((l) => l());
        });
      return loading;
    },
    setEnabled: (enabled: boolean) => update({ enabled }),
    setMode: (mode: EqMode) => update({ mode }),
    setGain(index: number, gainDb: number) {
      const gains = state.gains.slice();
      gains[index] = clamp(gainDb, -GRAPHIC_RANGE, GRAPHIC_RANGE);
      update({ gains });
    },
    setGains: (gains: number[]) => update({ gains: GRAPHIC_FREQS.map((_, i) => clamp(gains[i] ?? 0, -GRAPHIC_RANGE, GRAPHIC_RANGE)) }),
    setPreamp: (preampDb: number) => update({ preampDb: clamp(preampDb, LIMITS.preampDb.min, LIMITS.preampDb.max) }),
    /** A preamp just low enough that the advanced EQ's biggest boost doesn't clip. */
    autoPreamp: () => update({ preampDb: clamp(-maxBoostDb(state.bands, 0), LIMITS.preampDb.min, LIMITS.preampDb.max) }),
    setBands: (bands: Band[]) => update(bandsWith(bands)),
    updateBand: (id: string, change: Partial<Band>) => update(bandsWith(state.bands.map((b) => (b.id === id ? { ...b, ...change } : b)))),
    removeBand: (id: string) => update({ bands: state.bands.filter((b) => b.id !== id) }),
    /** Replaces the advanced EQ (a preset, an import, or the simple EQ copied over). */
    setAdvanced: (preampDb: number, bands: Band[]) =>
      update({ preampDb: clamp(preampDb, LIMITS.preampDb.min, LIMITS.preampDb.max), ...bandsWith(bands) }),
    /** Saves the advanced EQ under a name (replacing one of the same name). */
    savePreset(name: string) {
      const preset = { name, preampDb: state.preampDb, bands: state.bands };
      const others = state.presets.filter((p) => p.name.toLowerCase() !== name.toLowerCase());
      update({ presets: [...others, preset].sort((a, b) => a.name.localeCompare(b.name)) });
    },
    deletePreset: (name: string) => update({ presets: state.presets.filter((p) => p.name !== name) }),
    /** Writes any pending change now (e.g. before the app is closed). */
    flush() {
      if (saveTimer === null) return;
      clearTimer(saveTimer);
      saveNow();
    },
  };
}

export type EqStore = ReturnType<typeof createEqStore>;

export const eqStore = createEqStore({
  loadSaved: () => invoke("state_get", { key: "eq" }),
  save: (state) => invoke("state_set", { key: "eq", value: state }),
  apply: (config) => audioFx.set(config),
});

export function useEq() {
  return useSyncExternalStore(eqStore.subscribe, eqStore.getState);
}

let lastId = 0;
/** An id for a new band (stable while it exists; the engine follows its changes by it). */
export const newBandId = () => `b${Date.now().toString(36)}${(lastId++).toString(36)}`;
