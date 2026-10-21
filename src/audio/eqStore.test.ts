import { describe, expect, it, vi } from "vitest";
import type { FxConfig } from "./dspEngine";
import { responseDb } from "./eq";
import { GRAPHIC_FREQS, graphicBands, presetFor, SIMPLE_PRESETS } from "./eqPresets";
import { createEqStore, EQ_DEFAULTS, fxConfigFor, parseEq, simplePreampDb, type EqState } from "./eqStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

function setup(saved: unknown = null) {
  const applied: FxConfig[] = [];
  const saves: EqState[] = [];
  let timer: (() => void) | null = null;
  const store = createEqStore({
    loadSaved: async () => saved,
    save: async (s) => void saves.push(s),
    apply: (c) => void applied.push(c),
    setTimer: (fn) => (timer = fn),
    clearTimer: () => (timer = null),
  });
  return { store, applied, saves, runTimer: () => timer?.() };
}

const band = { id: "a", type: "peaking", freq: 1000, gainDb: 3, q: 1, channel: "both", enabled: true } as const;

describe("simple EQ presets", () => {
  it("every preset has a gain per band, inside the sliders' range", () => {
    for (const p of SIMPLE_PRESETS) {
      expect(p.gains).toHaveLength(GRAPHIC_FREQS.length);
      expect(p.gains.every((g) => Math.abs(g) <= 12)).toBe(true);
    }
    expect(new Set(SIMPLE_PRESETS.map((p) => p.name)).size).toBe(SIMPLE_PRESETS.length);
  });

  it("knows which preset the sliders show", () => {
    expect(presetFor(SIMPLE_PRESETS[1].gains)).toBe("Bass boost");
    expect(presetFor([0.5, ...SIMPLE_PRESETS[0].gains.slice(1)])).toBeNull();
  });

  it("sliders at 0 dB are off; the bands blend into a smooth curve", () => {
    const bands = graphicBands([0, 0, 0, 0, 0, 6, 0, 0, 0, 0]);
    expect(bands.filter((b) => b.enabled).map((b) => b.freq)).toEqual([1000]);
    const [at1k] = responseDb(bands, 0, [1000], 48_000);
    expect(at1k).toBeCloseTo(6, 1);
  });
});

describe("what the engine is told", () => {
  it("off: nothing at all", () => {
    expect(fxConfigFor({ ...EQ_DEFAULTS, gains: SIMPLE_PRESETS[1].gains })).toMatchObject({ eqEnabled: false, limiter: false, bands: [] });
  });

  it("simple: the ten bands, lowered just enough not to clip, with the limiter on", () => {
    const gains = SIMPLE_PRESETS[1].gains; // bass boost
    const c = fxConfigFor({ ...EQ_DEFAULTS, enabled: true, gains, preampDb: 5, bands: [band] });
    expect(c.bands).toHaveLength(10);
    expect(c.preampDb).toBeLessThan(-5);
    expect(c.preampDb).toBe(simplePreampDb(gains));
    expect(Math.max(...responseDb(c.bands, c.preampDb, [20, 31, 40, 62, 100], 48_000))).toBeLessThanOrEqual(0.01);
    expect(c.limiter).toBe(true);
  });

  it("advanced: its own bands and preamp", () => {
    const c = fxConfigFor({ ...EQ_DEFAULTS, enabled: true, mode: "advanced", preampDb: -3, bands: [band] });
    expect(c).toMatchObject({ eqEnabled: true, preampDb: -3, bands: [band], limiter: true });
  });
});

describe("saved settings", () => {
  it("damaged values fall back one by one", () => {
    const s = parseEq({
      enabled: true,
      mode: "weird",
      gains: [3, "x", 99],
      preampDb: -99,
      bands: [band, { id: "b", type: "wobble" }],
      presets: [{ name: "Mine", preampDb: 1, bands: [band] }, { nope: 1 }],
    });
    expect(s.enabled).toBe(true);
    expect(s.mode).toBe("simple");
    expect(s.gains.slice(0, 3)).toEqual([3, 0, 12]);
    expect(s.gains).toHaveLength(10);
    expect(s.preampDb).toBe(-30);
    expect(s.bands).toEqual([band]);
    expect(s.presets).toEqual([{ name: "Mine", preampDb: 1, bands: [band] }]);
    expect(parseEq("nonsense")).toEqual(EQ_DEFAULTS);
  });
});

describe("eq store", () => {
  it("loads the save and sends it to the engine", async () => {
    const { store, applied } = setup({ ...EQ_DEFAULTS, enabled: true, mode: "advanced", bands: [band] });
    await store.load();
    expect(store.getState().bands).toEqual([band]);
    expect(applied.at(-1)).toMatchObject({ eqEnabled: true, bands: [band] });
  });

  it("changes reach the engine at once and are saved shortly after, once", async () => {
    const { store, applied, saves, runTimer } = setup();
    await store.load();
    store.setEnabled(true);
    store.setGain(0, 4);
    store.setGain(0, 5);
    expect(applied.at(-1)?.bands[0].gainDb).toBe(5);
    expect(saves).toHaveLength(0);
    runTimer();
    expect(saves).toHaveLength(1);
    expect(saves[0].gains[0]).toBe(5);
  });

  it("a change made while the save is read isn't overwritten by it", async () => {
    const { store } = setup({ ...EQ_DEFAULTS, enabled: false });
    const loading = store.load();
    store.setEnabled(true);
    await loading;
    expect(store.getState().enabled).toBe(true);
  });

  it("bands: edits are kept in range, removing one, auto preamp", async () => {
    const { store } = setup();
    await store.load();
    store.setBands([band, { ...band, id: "b", freq: 100, gainDb: 6 }]);
    store.updateBand("a", { gainDb: 80 });
    expect(store.getState().bands[0].gainDb).toBe(24);
    store.removeBand("a");
    expect(store.getState().bands.map((b) => b.id)).toEqual(["b"]);
    store.autoPreamp();
    expect(store.getState().preampDb).toBeCloseTo(-6, 1);
  });

  it("presets: saved by name (same name replaces), loaded, deleted", async () => {
    const { store } = setup();
    await store.load();
    store.setAdvanced(-2, [band]);
    store.savePreset("Headphones");
    store.setAdvanced(0, []);
    store.savePreset("headphones");
    store.savePreset("Bass");
    expect(store.getState().presets.map((p) => [p.name, p.bands.length])).toEqual([
      ["Bass", 0],
      ["headphones", 0],
    ]);
    store.deletePreset("Bass");
    expect(store.getState().presets.map((p) => p.name)).toEqual(["headphones"]);
  });
});
