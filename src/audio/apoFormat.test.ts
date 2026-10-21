import { describe, expect, it } from "vitest";
import { octavesToQ, parseApo, toApo } from "./apoFormat";

const ids = () => {
  let n = 0;
  return () => `t${n++}`;
};

describe("Equalizer APO text", () => {
  it("reads an AutoEQ headphone correction", () => {
    const text = [
      "Preamp: -6.4 dB",
      "Filter 1: ON LSC Fc 105 Hz Gain 5.6 dB Q 0.70",
      "Filter 2: ON PK Fc 2270 Hz Gain 3.3 dB Q 1.23",
      "Filter 3: ON HSC Fc 10000 Hz Gain -2,5 dB Q 0.70",
    ].join("\r\n");
    const parsed = parseApo(text, ids());
    expect(parsed.preampDb).toBe(-6.4);
    expect(parsed.skipped).toEqual([]);
    expect(parsed.bands).toEqual([
      { id: "t0", type: "lowshelf", freq: 105, gainDb: 5.6, q: 0.7, channel: "both", enabled: true },
      { id: "t1", type: "peaking", freq: 2270, gainDb: 3.3, q: 1.23, channel: "both", enabled: true },
      { id: "t2", type: "highshelf", freq: 10000, gainDb: -2.5, q: 0.7, channel: "both", enabled: true },
    ]);
  });

  it("follows Channel lines, keeps switched-off filters off, and says what it skipped", () => {
    const text = [
      "# a Peace preset",
      "Channel: L",
      "Filter: ON PK Fc 100 Hz Gain -3 dB BW Oct 1",
      "Channel: R",
      "Filter: OFF HP Fc 30 Hz",
      "Channel: C",
      "Filter: ON PK Fc 500 Hz Gain 2 dB Q 1",
      "Channel: all",
      "Filter: ON NO Fc 60 Hz Q 30",
      "Filter: ON BP Fc 60 Hz Q 2",
      "Include: other.txt",
    ].join("\n");
    const { bands, skipped } = parseApo(text, ids());
    expect(bands.map((b) => [b.type, b.channel, b.enabled])).toEqual([
      ["peaking", "left", true],
      ["highpass", "right", false],
      ["notch", "both", true],
    ]);
    expect(bands[0].q).toBeCloseTo(octavesToQ(1)); // 1.414
    expect(bands[1].q).toBeCloseTo(0.7071);
    expect(skipped).toHaveLength(3);
    expect(skipped[0]).toMatch(/Channel|left or right/);
    expect(skipped[1]).toMatch(/BP/);
    expect(skipped[2]).toMatch(/Include/);
  });

  it("brings values outside the EQ's range inside it", () => {
    const { preampDb, bands } = parseApo("Preamp: -60 dB\nFilter 1: ON PK Fc 5 Hz Gain 40 dB Q 90", ids());
    expect(preampDb).toBe(-30);
    expect(bands[0]).toMatchObject({ freq: 10, gainDb: 24, q: 30 });
  });

  it("writes text that reads back the same", () => {
    const { bands } = parseApo(
      "Filter: ON PK Fc 1000 Hz Gain 2 dB Q 1\nChannel: R\nFilter: OFF LSC Fc 80 Hz Gain -4 dB Q 0.71\nChannel: all\nFilter: ON LPQ Fc 15000 Hz Q 0.71",
      ids(),
    );
    const text = toApo(-2.5, bands);
    expect(text).toBe(
      [
        "Preamp: -2.5 dB",
        "Filter 1: ON PK Fc 1000 Hz Gain 2 dB Q 1",
        "Channel: R",
        "Filter 2: OFF LSC Fc 80 Hz Gain -4 dB Q 0.71",
        "Channel: all",
        "Filter 3: ON LPQ Fc 15000 Hz Q 0.71",
      ].join("\n"),
    );
    const again = parseApo(text, ids());
    expect(again.preampDb).toBe(-2.5);
    expect(again.bands).toEqual(bands);
  });
});
