import { describe, expect, it } from "vitest";
import { bandProblems, clampBand, coefficients, filterResponseDb, logFrequencies, maxBoostDb, responseDb, type Band } from "./eq";

const band = (over: Partial<Band> = {}): Band => ({
  id: "b1", type: "peaking", freq: 1000, gainDb: 6, q: 1, channel: "both", enabled: true, ...over,
});
const at = (b: Band, f: number, sr = 48_000) => filterResponseDb(coefficients(b.type, b.freq, b.gainDb, b.q, sr), f, sr);

describe("band validation", () => {
  it("accepts a valid band", () => {
    expect(bandProblems(band())).toEqual([]);
  });

  it("names every problem", () => {
    expect(bandProblems({ id: "", type: "wobble", freq: 5, gainDb: 40, q: 0, channel: "middle", enabled: "yes" })).toEqual([
      "id is missing",
      'unknown filter type "wobble"',
      "freq must be 10–22000 Hz",
      "gainDb must be -24–24 dB",
      "q must be 0.1–30",
      'unknown channel "middle"',
      "enabled must be true or false",
    ]);
    expect(bandProblems({ ...band(), freq: Number.NaN })).toEqual(["freq must be a number"]);
    expect(bandProblems(null)).toEqual(["not a band"]);
  });

  it("clamps values into range", () => {
    expect(clampBand(band({ freq: 1, gainDb: 99, q: 100 }))).toMatchObject({ freq: 10, gainDb: 24, q: 30 });
  });
});

describe("filter response", () => {
  it("peaking: the gain at its frequency, nothing far away", () => {
    expect(at(band(), 1000)).toBeCloseTo(6, 6);
    expect(at(band({ gainDb: -9 }), 1000)).toBeCloseTo(-9, 6);
    expect(Math.abs(at(band(), 20))).toBeLessThan(0.05);
    expect(Math.abs(at(band(), 20_000))).toBeLessThan(0.1);
  });

  it("shelves: full gain on their side, half at the corner, none on the other", () => {
    const low = band({ type: "lowshelf", freq: 200, gainDb: 8, q: Math.SQRT1_2 });
    expect(at(low, 15)).toBeCloseTo(8, 1);
    expect(at(low, 200)).toBeCloseTo(4, 6);
    expect(Math.abs(at(low, 15_000))).toBeLessThan(0.05);
    const high = band({ type: "highshelf", freq: 4000, gainDb: -6, q: Math.SQRT1_2 });
    expect(at(high, 20_000)).toBeCloseTo(-6, 0);
    expect(at(high, 4000)).toBeCloseTo(-3, 6);
    expect(Math.abs(at(high, 50))).toBeLessThan(0.05);
  });

  it("low-pass and high-pass: -3 dB at the cutoff (Butterworth Q), 12 dB per octave beyond", () => {
    const lp = band({ type: "lowpass", freq: 1000, q: Math.SQRT1_2 });
    expect(at(lp, 1000)).toBeCloseTo(-3.0103, 3);
    expect(at(lp, 100)).toBeCloseTo(0, 2);
    expect(at(lp, 4000) - at(lp, 8000)).toBeGreaterThan(11);
    const hp = band({ type: "highpass", freq: 1000, q: Math.SQRT1_2 });
    expect(at(hp, 1000)).toBeCloseTo(-3.0103, 3);
    expect(at(hp, 10_000)).toBeCloseTo(0, 1);
  });

  it("notch: removes its frequency, leaves the rest", () => {
    const notch = band({ type: "notch", freq: 50, q: 5 });
    expect(at(notch, 50)).toBeLessThan(-100);
    expect(Math.abs(at(notch, 1000))).toBeLessThan(0.01);
  });

  it("gain is ignored by the filters without one", () => {
    expect(at(band({ type: "lowpass", gainDb: 12 }), 100)).toBeCloseTo(at(band({ type: "lowpass", gainDb: 0 }), 100), 9);
  });

  it("frequencies near or above half the sample rate stay stable", () => {
    const c = coefficients("peaking", 22_000, 6, 1, 44_100);
    expect(Object.values(c).every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(filterResponseDb(c, 22_050, 44_100))).toBe(true);
  });
});

describe("the whole EQ", () => {
  it("flat with no bands, and the preamp shifts everything", () => {
    const freqs = logFrequencies(8);
    expect(responseDb([], 0, freqs, 48_000)).toEqual(freqs.map(() => 0));
    expect(responseDb([], -3, freqs, 48_000)).toEqual(freqs.map(() => -3));
  });

  it("bands add up; disabled bands and other channels' bands don't count", () => {
    const a = band({ id: "a", gainDb: 3 });
    const b = band({ id: "b", gainDb: 4 });
    expect(responseDb([a, b], 0, [1000], 48_000)[0]).toBeCloseTo(7, 6);
    expect(responseDb([a, { ...b, enabled: false }], 0, [1000], 48_000)[0]).toBeCloseTo(3, 6);
    expect(responseDb([a, { ...b, channel: "right" }], 0, [1000], 48_000, "left")[0]).toBeCloseTo(3, 6);
    expect(responseDb([a, { ...b, channel: "right" }], 0, [1000], 48_000, "right")[0]).toBeCloseTo(7, 6);
  });

  it("logFrequencies spans 20 Hz to 20 kHz", () => {
    const f = logFrequencies(4);
    expect(f[0]).toBeCloseTo(20, 9);
    expect(f[3]).toBeCloseTo(20_000, 6);
    expect(f[1]).toBeCloseTo(200, 6);
  });

  it("maxBoostDb finds the biggest boost, narrow ones too; cuts count as none", () => {
    expect(maxBoostDb([], 0)).toBe(0);
    expect(maxBoostDb([band({ gainDb: -6 })], 0)).toBe(0);
    expect(maxBoostDb([band({ gainDb: 9, q: 30, freq: 1234 })], -2)).toBeCloseTo(7, 3);
    expect(maxBoostDb([band({ gainDb: 6, channel: "right" })], 0)).toBeCloseTo(6, 3);
  });
});
