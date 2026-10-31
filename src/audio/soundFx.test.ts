import { describe, expect, it, vi } from "vitest";
import { createSoundFx, describeSound, isSoundOn, parseSound, SOUND_OFF, SOUND_PRESETS, soundPresetFor } from "./soundFx";

const slowed = SOUND_PRESETS.find((p) => p.name === "Slowed + reverb")!;

function store(saved: unknown = null) {
  const applied: unknown[] = [];
  const saves: unknown[] = [];
  let pending: (() => void) | null = null;
  const fx = createSoundFx({
    loadSaved: async () => saved,
    save: async (s) => void saves.push(s),
    apply: (s) => void applied.push(s),
    setTimer: (fn) => (pending = fn),
    clearTimer: () => (pending = null),
  });
  return { fx, applied, saves, runSave: () => pending?.() };
}

describe("sound effects", () => {
  it("starts off and hands the saved settings to the player", async () => {
    const { fx, applied } = store({ speed: 0.85, pitchWithSpeed: true, reverb: 0.45 });
    expect(fx.getState()).toEqual(SOUND_OFF);
    await fx.load();
    expect(applied).toEqual([slowed.settings]);
    expect(soundPresetFor(fx.getState())).toBe("Slowed + reverb");
  });

  it("applies changes at once and saves them shortly after", () => {
    const { fx, applied, saves, runSave } = store();
    fx.set({ reverb: 0.3 });
    fx.set({ vocalRemoval: 1 });
    expect(applied).toHaveLength(2);
    expect(saves).toEqual([]);
    runSave();
    expect(saves).toEqual([{ ...SOUND_OFF, reverb: 0.3, vocalRemoval: 1 }]);
    fx.reset();
    expect(isSoundOn(fx.getState())).toBe(false);
  });

  it("makes damaged or out-of-range saves safe", () => {
    expect(parseSound({ speed: 9, pitchSemitones: -40.4, reverb: "lots", vocalRemoval: -1, pitchWithSpeed: "yes" })).toEqual({
      speed: 1.5,
      pitchSemitones: -12,
      pitchWithSpeed: false,
      reverb: 0,
      vocalRemoval: 0,
    });
    expect(parseSound(null)).toEqual(SOUND_OFF);
  });

  it("says what's on in a few words", () => {
    expect(describeSound(SOUND_OFF)).toBeNull();
    expect(describeSound({ ...SOUND_OFF, pitchWithSpeed: true })).toBeNull(); // at normal speed it changes nothing
    expect(describeSound(slowed.settings)).toBe("Slowed + reverb");
    expect(describeSound({ ...SOUND_OFF, speed: 0.9, pitchSemitones: -2, reverb: 0.2, vocalRemoval: 0.5 })).toBe("0.9× · −2 st · Reverb · No vocals");
  });

  it("a failing player doesn't break the settings", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fx = createSoundFx({ loadSaved: async () => null, save: async () => {}, apply: () => Promise.reject(new Error("no player")) });
    fx.set({ speed: 1.2 });
    expect(fx.getState().speed).toBe(1.2);
    warn.mockRestore();
  });
});
