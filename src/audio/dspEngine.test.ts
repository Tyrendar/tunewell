import { describe, expect, it } from "vitest";
import { createDspEngine, FX_OFF, RAMP_MS, type FxConfig } from "./dspEngine";
import { coefficients, filterResponseDb, type Band } from "./eq";
import saved from "../../contracts/dsp_vectors.json";

// Node's, while the tests run (the app's types are the browser's).
declare const process: { env: Record<string, string | undefined> };

const band = (over: Partial<Band> = {}): Band => ({
  id: "b1", type: "peaking", freq: 1000, gainDb: 6, q: 1, channel: "both", enabled: true, ...over,
});
const fx = (over: Partial<FxConfig> = {}): FxConfig => ({ ...FX_OFF, eqEnabled: true, limiter: true, ...over });

/** Interleaved test sound: per channel a sum of sines; the default one has a click now and then. */
function signal(frames: number, channels: number, sampleRate: number, given?: [number, number][]) {
  const tones = given ?? [[440, 0.4], [3100, 0.2]];
  const buf = new Float32Array(frames * channels);
  for (let n = 0; n < frames; n++) {
    for (let ch = 0; ch < channels; ch++) {
      let v = 0;
      for (const [f, a] of tones) v += a * Math.sin((2 * Math.PI * f * n) / sampleRate + ch);
      if (!given && n % 997 === 0) v += 0.3;
      buf[n * channels + ch] = v;
    }
  }
  return buf;
}

/** Runs the engine over `input` in chunks, applying each step's settings at its frame. */
function run(input: Float32Array, channels: number, sampleRate: number, steps: { at: number; config: FxConfig; snap?: boolean }[], chunk = 128) {
  const engine = createDspEngine(sampleRate, channels);
  const out = input.slice();
  const frames = input.length / channels;
  for (let at = 0; at < frames; at += chunk) {
    for (const s of steps) if (s.at >= at && s.at < at + chunk) engine.setConfig(s.config, s.snap);
    engine.process(out.subarray(at * channels, Math.min(frames, at + chunk) * channels), Math.min(chunk, frames - at));
  }
  return { out, engine };
}

/** The output, moved back by the limiter's delay, next to the input it came from. */
const aligned = (input: Float32Array, out: Float32Array, channels: number, latency: number) => ({
  input: input.subarray(0, input.length - latency * channels),
  out: out.subarray(latency * channels),
});

const maxStep = (buf: Float32Array, channels: number, ch = 0) => {
  let m = 0;
  for (let i = channels + ch; i < buf.length; i += channels) m = Math.max(m, Math.abs(buf[i] - buf[i - channels]));
  return m;
};

const rms = (buf: Float32Array, from: number, to: number, channels = 1, ch = 0) => {
  let s = 0, n = 0;
  for (let i = from * channels + ch; i < to * channels; i += channels, n++) s += buf[i] * buf[i];
  return Math.sqrt(s / n);
};

describe("dsp engine: bypass", () => {
  it("with everything off the sound is untouched, only delayed by the limiter's lookahead", () => {
    const input = signal(4000, 2, 48_000);
    const { out, engine } = run(input, 2, 48_000, [{ at: 0, config: FX_OFF, snap: true }]);
    expect(engine.latencyFrames).toBe(239);
    const a = aligned(input, out, 2, engine.latencyFrames);
    expect(Array.from(a.out)).toEqual(Array.from(a.input));
    expect(Array.from(out.subarray(0, engine.latencyFrames * 2)).every((v) => v === 0)).toBe(true);
  });

  it("a flat EQ (no bands, 0 dB) is untouched too", () => {
    const input = signal(3000, 2, 44_100);
    const { out, engine } = run(input, 2, 44_100, [{ at: 0, config: fx({ limiter: false }), snap: true }]);
    const a = aligned(input, out, 2, engine.latencyFrames);
    expect(Array.from(a.out)).toEqual(Array.from(a.input));
  });

  it("switching the EQ off brings the sound back to untouched after the fade", () => {
    const input = signal(9600, 2, 48_000);
    const on = fx({ limiter: false, preampDb: -3, bands: [band({ gainDb: 9 })] });
    const { out, engine } = run(input, 2, 48_000, [
      { at: 0, config: on, snap: true },
      { at: 2048, config: { ...on, eqEnabled: false } },
    ]);
    const a = aligned(input, out, 2, engine.latencyFrames);
    const settled = 2048 + 128 + Math.ceil((RAMP_MS * 48) + 32) + 50; // + a band's ringing dies out
    for (let i = settled * 2; i < a.out.length; i++) expect(a.out[i]).toBeCloseTo(a.input[i], 4);
  });
});

describe("dsp engine: filtering", () => {
  it("each band sounds as the response graph says", () => {
    for (const b of [
      band({ gainDb: 6, freq: 1000 }),
      band({ type: "lowshelf", freq: 300, gainDb: -8, q: 0.7 }),
      band({ type: "highpass", freq: 2000, q: 0.7 }),
      band({ type: "notch", freq: 1000, q: 2 }),
    ]) {
      for (const f of [250, 1000, 4000]) {
        const input = signal(9600, 1, 48_000, [[f, 0.25]]);
        const { out } = run(input, 1, 48_000, [{ at: 0, config: fx({ limiter: false, bands: [b] }), snap: true }]);
        const expected = filterResponseDb(coefficients(b.type, b.freq, b.gainDb, b.q, 48_000), f, 48_000);
        const measured = 20 * Math.log10(rms(out, 4800, 9600) / rms(input, 4800, 9600));
        if (expected < -60) expect(measured).toBeLessThan(-60); // a notch's centre: down to float precision
        else expect(measured).toBeCloseTo(expected, 1);
      }
    }
  });

  it("left and right bands each change one channel only", () => {
    const input = signal(9600, 2, 48_000, [[1000, 0.2]]);
    const { out } = run(input, 2, 48_000, [{ at: 0, config: fx({ limiter: false, bands: [band({ gainDb: 12, channel: "right" })] }), snap: true }]);
    const gainDb = (ch: number) => 20 * Math.log10(rms(out, 4800, 9600, 2, ch) / rms(input, 4800, 9600, 2, ch));
    expect(gainDb(0)).toBeCloseTo(0, 1);
    expect(gainDb(1)).toBeCloseTo(12, 1);
  });

  it("mono plays the 'both' and 'left' bands", () => {
    const input = signal(9600, 1, 48_000, [[1000, 0.1]]);
    const { out } = run(input, 1, 48_000, [{
      at: 0, config: fx({ limiter: false, bands: [band({ id: "a", gainDb: 3 }), band({ id: "b", gainDb: 4, channel: "left" }), band({ id: "c", gainDb: 5, channel: "right" })] }), snap: true,
    }]);
    expect(20 * Math.log10(rms(out, 4800, 9600) / rms(input, 4800, 9600))).toBeCloseTo(7, 1);
  });

  it("the preamp and the normalization gain add up", () => {
    const input = signal(4800, 1, 48_000, [[1000, 0.1]]);
    const { out } = run(input, 1, 48_000, [{ at: 0, config: fx({ limiter: false, preampDb: -4, gainDb: 2.5 }), snap: true }]);
    expect(20 * Math.log10(rms(out, 2400, 4800) / rms(input, 2400, 4800))).toBeCloseTo(-1.5, 2);
  });

  it("the normalization gain applies with the EQ off; the preamp doesn't", () => {
    const input = signal(4800, 1, 48_000, [[1000, 0.1]]);
    const { out } = run(input, 1, 48_000, [{ at: 0, config: { ...FX_OFF, preampDb: -6, gainDb: -3 }, snap: true }]);
    expect(20 * Math.log10(rms(out, 2400, 4800) / rms(input, 2400, 4800))).toBeCloseTo(-3, 2);
  });

  it("reset forgets the sound so far: the same input gives the same output again", () => {
    const engine = createDspEngine(48_000, 2);
    engine.setConfig(fx({ bands: [band({ type: "lowpass", freq: 300, q: 4 })] }), true);
    const first = signal(2048, 2, 48_000);
    const again = first.slice();
    engine.process(first, 2048);
    engine.reset();
    engine.process(again, 2048);
    expect(Array.from(again)).toEqual(Array.from(first));
  });
});

describe("dsp engine: no clicks while settings change", () => {
  // A 1 kHz sine at 0.5 moves at most 0.5 * 2π * 1000 / 48000 ≈ 0.065 per sample; at +12 dB, 0.26.
  const slew = (amp: number) => amp * 2 * Math.PI * 1000 / 48_000;

  it("gain, frequency and Q glide", () => {
    const input = signal(19_200, 1, 48_000, [[1000, 0.5]]);
    const steps = [
      { at: 0, config: fx({ limiter: false, bands: [band({ gainDb: 0 })] }), snap: true },
      { at: 4096, config: fx({ limiter: false, bands: [band({ gainDb: 12 })] }) },
      { at: 8192, config: fx({ limiter: false, bands: [band({ gainDb: 12, freq: 3000, q: 8 })] }) },
      { at: 12_288, config: fx({ limiter: false, preampDb: -12, bands: [band({ gainDb: -12, freq: 3000, q: 8 })] }) },
    ];
    const { out } = run(input, 1, 48_000, steps);
    expect(maxStep(out, 1)).toBeLessThan(slew(0.5 * 4) * 1.05);
  });

  it("switching a band on, off, to another type, adding and removing it fade it", () => {
    const input = signal(24_000, 1, 48_000, [[1000, 0.5]]);
    const b = band({ gainDb: 12 });
    const steps = [
      { at: 0, config: fx({ limiter: false }), snap: true },
      { at: 2048, config: fx({ limiter: false, bands: [b] }) },
      { at: 6144, config: fx({ limiter: false, bands: [{ ...b, enabled: false }] }) },
      { at: 10_240, config: fx({ limiter: false, bands: [{ ...b, type: "lowpass" as const, freq: 400, q: 0.7 }] }) },
      { at: 14_336, config: fx({ limiter: false, bands: [{ ...b, type: "highpass" as const, freq: 400, q: 0.7 }] }) },
      { at: 18_432, config: fx({ limiter: false, bands: [] }) },
    ];
    const { out } = run(input, 1, 48_000, steps);
    expect(maxStep(out, 1)).toBeLessThan(slew(0.5 * 4) * 1.05);
    // The same changes all at once (snapped) jump: what the fades avoid.
    const snapped = run(input, 1, 48_000, steps.map((s) => ({ ...s, snap: true })));
    expect(maxStep(snapped.out, 1)).toBeGreaterThan(maxStep(out, 1));
  });
});

describe("dsp engine: limiter and headroom", () => {
  const peak = (buf: Float32Array) => buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const ceilingDb = -1;
  const ceiling = Math.pow(10, ceilingDb / 20);

  it("keeps every sample under the ceiling, also when gain and EQ boosts add up", () => {
    const input = signal(48_000, 2, 48_000, [[60, 0.5], [1000, 0.4], [9000, 0.1]]);
    const config = fx({ gainDb: 6, bands: [band({ type: "lowshelf", freq: 120, gainDb: 10, q: 0.7 }), band({ freq: 9000, gainDb: 8 })], ceilingDb });
    const { out } = run(input, 2, 48_000, [{ at: 0, config, snap: true }]);
    expect(peak(out)).toBeLessThanOrEqual(ceiling + 1e-7);
    // The limiter works on the gain smoothly, without clicks of its own.
    expect(maxStep(out, 2)).toBeLessThan(0.5);
  });

  it("leaves sound under the ceiling alone", () => {
    const input = signal(9600, 2, 48_000, [[440, 0.3], [5000, 0.2]]);
    const { out, engine } = run(input, 2, 48_000, [{ at: 0, config: fx({ ceilingDb }), snap: true }]);
    const a = aligned(input, out, 2, engine.latencyFrames);
    expect(Array.from(a.out)).toEqual(Array.from(a.input));
  });

  it("recovers after a loud part", () => {
    const loud = signal(9600, 1, 48_000, [[440, 1.5]]);
    const quiet = signal(48_000, 1, 48_000, [[440, 0.3]]);
    const input = new Float32Array(loud.length + quiet.length);
    input.set(loud);
    input.set(quiet, loud.length);
    const { out } = run(input, 1, 48_000, [{ at: 0, config: fx({ ceilingDb }), snap: true }]);
    expect(peak(out.subarray(0, 9600))).toBeLessThanOrEqual(ceiling + 1e-7);
    // A second after the loud part ends, the gain is back to (nearly) none.
    expect(rms(out, 9600 + 48_000 - 4800, 9600 + 48_000) / rms(input, 9600 + 48_000 - 4800, 9600 + 48_000)).toBeGreaterThan(0.99);
  });

  it("without the limiter, peaks over the ceiling pass (up to full scale)", () => {
    const input = signal(4800, 1, 48_000, [[440, 0.95]]);
    const { out } = run(input, 1, 48_000, [{ at: 0, config: FX_OFF, snap: true }]);
    expect(peak(out)).toBeGreaterThan(ceiling);
    expect(peak(out)).toBeLessThanOrEqual(1);
  });
});

/**
 * Test vectors for EqEngine.kt: the same input and settings must give the same output there.
 * After an intended change to the engine: UPDATE_CONTRACTS=1 npx vitest run src/audio/dspEngine.test.ts
 */
describe("dsp engine: shared test vectors", () => {
  const CONTRACT = "contracts/dsp_vectors.json";
  const coefficientCases = [
    ["peaking", 1000, 6, 1, 48_000], ["peaking", 80, -12, 4, 44_100], ["lowshelf", 120, 8, 0.707, 48_000],
    ["highshelf", 8000, -5, 0.9, 44_100], ["lowpass", 500, 0, 2, 48_000], ["highpass", 30, 0, 0.707, 44_100],
    ["notch", 60, 0, 10, 48_000], ["peaking", 22_000, 3, 1, 44_100],
  ] as const;
  const responseFreqs = [20, 100, 1000, 5000, 15_000];
  const stepCases: { name: string; sampleRate: number; channels: number; frames: number; steps: { at: number; config: FxConfig; snap?: boolean }[] }[] = [
    {
      name: "bands glide, fade and switch type",
      sampleRate: 48_000,
      channels: 2,
      frames: 6144,
      steps: [
        { at: 0, config: fx({ preampDb: -2, bands: [band({ id: "a", gainDb: 5 }), band({ id: "b", type: "lowshelf", freq: 150, gainDb: 4, q: 0.7, channel: "left" })] }), snap: true },
        { at: 1024, config: fx({ preampDb: -2, bands: [band({ id: "a", gainDb: -6, freq: 2500, q: 3 }), band({ id: "b", type: "lowshelf", freq: 150, gainDb: 4, q: 0.7, channel: "left" })] }) },
        { at: 2560, config: fx({ preampDb: 0, gainDb: 3, bands: [band({ id: "a", type: "highpass", freq: 200, q: 0.7 }), band({ id: "c", type: "notch", freq: 3100, q: 4, channel: "right" })] }) },
        { at: 4096, config: { ...fx({ gainDb: 3, bands: [band({ id: "a", type: "highpass", freq: 200, q: 0.7 })] }), eqEnabled: false } },
      ],
    },
    {
      name: "limiter on loud mono at 44.1 kHz",
      sampleRate: 44_100,
      channels: 1,
      frames: 4096,
      steps: [{ at: 0, config: fx({ gainDb: 9, ceilingDb: -1, bands: [band({ type: "highshelf", freq: 3000, gainDb: 6, q: 0.7 })] }), snap: true }],
    },
  ];

  const build = () => ({
    about: "Generated by src/audio/dspEngine.test.ts; checked by EqEngineTest.kt. Inputs: see signal() there (tones 440 Hz × 0.4 and 3100 Hz × 0.2, phase + channel, +0.3 every 997th frame).",
    responseFreqs,
    coefficients: coefficientCases.map(([type, freq, gainDb, q, sampleRate]) => {
      const c = coefficients(type, freq, gainDb, q, sampleRate);
      return { type, freq, gainDb, q, sampleRate, a1: c.a1, a2: c.a2, a3: c.a3, m0: c.m0, m1: c.m1, m2: c.m2, responseDb: responseFreqs.map((f) => filterResponseDb(c, f, sampleRate)) };
    }),
    processing: stepCases.map((c) => {
      const { out } = run(signal(c.frames, c.channels, c.sampleRate), c.channels, c.sampleRate, c.steps);
      // Every 7th sample keeps the file small while still covering every part of the run.
      return { ...c, chunk: 128, every: 7, output: Array.from(out).filter((_, i) => i % 7 === 0).map((v) => Math.round(v * 1e7) / 1e7) };
    }),
  });

  it("match the file (regenerate with UPDATE_CONTRACTS=1 after an intended change)", async () => {
    const fresh = build();
    if (process.env.UPDATE_CONTRACTS) {
      const fs = await import(/* @vite-ignore */ "node:" + "fs");
      fs.writeFileSync(CONTRACT, JSON.stringify(fresh, null, 1) + "\n");
      return;
    }
    expect(saved.coefficients).toEqual(JSON.parse(JSON.stringify(fresh.coefficients)));
    saved.processing.forEach((p: { output: number[] }, i: number) => {
      const out = fresh.processing[i].output;
      expect(p.output.length).toBe(out.length);
      p.output.forEach((v, j) => expect(Math.abs(v - out[j])).toBeLessThan(2e-6));
    });
  });
});
