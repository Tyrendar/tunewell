import { describe, expect, it } from "vitest";
import { createShuffleSettings, DEFAULT_WEIGHTS, parseShuffleSettings, SHUFFLE_DEFAULTS } from "./settings";

describe("shuffle settings", () => {
  it("defaults to Classic, and makes damaged saves safe value by value", () => {
    expect(parseShuffleSettings(null)).toEqual(SHUFFLE_DEFAULTS);
    expect(
      parseShuffleSettings({ mode: "chaos", artistSeparation: 99, avoidRepeatsDays: 3, discovery: "max", weights: { taste: 5, novelty: "x" } }),
    ).toEqual({ ...SHUFFLE_DEFAULTS, artistSeparation: 6, weights: { ...DEFAULT_WEIGHTS, taste: 1 } });
  });

  it("a mode that isn't available yet falls back to Classic", () => {
    expect(parseShuffleSettings({ mode: "discovery" }).mode).toBe("classic");
    expect(parseShuffleSettings({ mode: "smart" }).mode).toBe("smart");
  });

  it("changes apply at once and are saved shortly after", async () => {
    const saves: unknown[] = [];
    let pending: (() => void) | null = null;
    const s = createShuffleSettings({
      loadSaved: async () => ({ artistSeparation: 2 }),
      save: async (v) => void saves.push(v),
      setTimer: (fn) => (pending = fn),
      clearTimer: () => (pending = null),
    });
    await s.load();
    expect(s.getState().artistSeparation).toBe(2);
    s.set({ discovery: "high" });
    expect(s.getState().discovery).toBe("high");
    expect(saves).toEqual([]);
    pending!();
    expect(saves).toHaveLength(1);
  });
});
