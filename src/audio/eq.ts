/**
 * The equalizer's filters: what a band is, which settings are allowed, and the math both
 * audio engines use (src/audio/dspEngine.ts, the reference, and EqEngine.kt on Android) and
 * the response graph draws.
 *
 * Each band is a state-variable filter (Andrew Simper, "Linear trapezoidal integrated SVF").
 * Its responses equal the classic RBJ biquads, and it stays stable and quiet while its
 * settings glide, which plain biquads don't. Because the trapezoidal filter is the bilinear
 * transform of an analog filter, the response below is exact, not an approximation.
 */

export type BandType = "peaking" | "lowshelf" | "highshelf" | "lowpass" | "highpass" | "notch";
export type BandChannel = "both" | "left" | "right";

export const BAND_TYPES: BandType[] = ["peaking", "lowshelf", "highshelf", "lowpass", "highpass", "notch"];
export const BAND_CHANNELS: BandChannel[] = ["both", "left", "right"];

export interface Band {
  /** Stable while the band exists (the engines follow a band's changes by it). */
  id: string;
  type: BandType;
  /** Hz. */
  freq: number;
  /** dB; ignored by low-pass, high-pass and notch. */
  gainDb: number;
  q: number;
  channel: BandChannel;
  enabled: boolean;
}

export const LIMITS = {
  freq: { min: 10, max: 22_000 },
  gainDb: { min: -24, max: 24 },
  q: { min: 0.1, max: 30 },
  preampDb: { min: -30, max: 12 },
  bands: 20,
} as const;

/** Filters can't go past this share of the sample rate (the bilinear warp explodes at half). */
const MAX_FREQ_RATIO = 0.45;

export const usesGain = (type: BandType) => type === "peaking" || type === "lowshelf" || type === "highshelf";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Problems with a band, in words; empty when it's fine. */
export function bandProblems(band: unknown): string[] {
  if (!band || typeof band !== "object") return ["not a band"];
  const b = band as Record<string, unknown>;
  const problems: string[] = [];
  const num = (key: string, { min, max }: { min: number; max: number }, unit: string) => {
    const v = b[key];
    if (typeof v !== "number" || !Number.isFinite(v)) problems.push(`${key} must be a number`);
    else if (v < min || v > max) problems.push(`${key} must be ${min}–${max}${unit}`);
  };
  if (typeof b.id !== "string" || !b.id) problems.push("id is missing");
  if (!BAND_TYPES.includes(b.type as BandType)) problems.push(`unknown filter type ${JSON.stringify(b.type)}`);
  num("freq", LIMITS.freq, " Hz");
  num("gainDb", LIMITS.gainDb, " dB");
  num("q", LIMITS.q, "");
  if (!BAND_CHANNELS.includes(b.channel as BandChannel)) problems.push(`unknown channel ${JSON.stringify(b.channel)}`);
  if (typeof b.enabled !== "boolean") problems.push("enabled must be true or false");
  return problems;
}

/** A band brought inside the limits (for values typed or dragged slightly out of range). */
export function clampBand(band: Band): Band {
  return {
    ...band,
    freq: clamp(band.freq, LIMITS.freq.min, LIMITS.freq.max),
    gainDb: clamp(band.gainDb, LIMITS.gainDb.min, LIMITS.gainDb.max),
    q: clamp(band.q, LIMITS.q.min, LIMITS.q.max),
  };
}

/**
 * One band's filter at a sample rate. Per sample (v0 the input; ic1, ic2 the state):
 *   v3 = v0 - ic2;  v1 = a1*ic1 + a2*v3;  v2 = ic2 + a2*ic1 + a3*v3
 *   ic1 = 2*v1 - ic1;  ic2 = 2*v2 - ic2;  out = m0*v0 + m1*v1 + m2*v2
 */
export interface Coefficients {
  g: number;
  k: number;
  a1: number;
  a2: number;
  a3: number;
  m0: number;
  m1: number;
  m2: number;
}

export function coefficients(type: BandType, freq: number, gainDb: number, q: number, sampleRate: number): Coefficients {
  const f = clamp(freq, LIMITS.freq.min, sampleRate * MAX_FREQ_RATIO);
  const qq = clamp(q, LIMITS.q.min, LIMITS.q.max);
  const A = Math.pow(10, gainDb / 40);
  let g = Math.tan((Math.PI * f) / sampleRate);
  let k = 1 / qq;
  let m0 = 1, m1 = 0, m2 = 0;
  switch (type) {
    case "lowpass":
      m0 = 0; m1 = 0; m2 = 1;
      break;
    case "highpass":
      m0 = 1; m1 = -k; m2 = -1;
      break;
    case "notch":
      m0 = 1; m1 = -k; m2 = 0;
      break;
    case "peaking":
      k = 1 / (qq * A);
      m0 = 1; m1 = k * (A * A - 1); m2 = 0;
      break;
    case "lowshelf":
      g /= Math.sqrt(A);
      m0 = 1; m1 = k * (A - 1); m2 = A * A - 1;
      break;
    case "highshelf":
      g *= Math.sqrt(A);
      m0 = A * A; m1 = k * (1 - A) * A; m2 = 1 - A * A;
      break;
  }
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  return { g, k, a1, a2, a3, m0, m1, m2 };
}

/** A filter's gain at `freq` Hz, in dB. */
export function filterResponseDb(c: Coefficients, freq: number, sampleRate: number): number {
  // The analog prototype at the pre-warped frequency: H = m0 + (m1*s + m2) / (s² + k*s + 1).
  const w = Math.tan((Math.PI * Math.min(freq, sampleRate * 0.4999)) / sampleRate) / c.g;
  // s = jw: denominator (1 - w²) + j*k*w, numerator m2 + j*m1*w.
  const dRe = 1 - w * w, dIm = c.k * w;
  const nRe = c.m2, nIm = c.m1 * w;
  const den = dRe * dRe + dIm * dIm;
  const re = c.m0 + (nRe * dRe + nIm * dIm) / den;
  const im = (nIm * dRe - nRe * dIm) / den;
  const mag = Math.sqrt(re * re + im * im);
  return 20 * Math.log10(Math.max(mag, 1e-12));
}

export const bandCoefficients = (b: Band, sampleRate: number) => coefficients(b.type, b.freq, b.gainDb, b.q, sampleRate);

/** The whole EQ's gain at each frequency (dB): preamp plus every enabled band on that channel. */
export function responseDb(
  bands: Band[], preampDb: number, freqs: number[], sampleRate: number, channel: "left" | "right" = "left",
): number[] {
  const active = bands.filter((b) => b.enabled && (b.channel === "both" || b.channel === channel)).map((b) => bandCoefficients(b, sampleRate));
  return freqs.map((f) => active.reduce((sum, c) => sum + filterResponseDb(c, f, sampleRate), preampDb));
}

/** `n` frequencies from 20 Hz to 20 kHz, evenly spaced on a log scale (the graph's x axis). */
export function logFrequencies(n: number, lo = 20, hi = 20_000): number[] {
  return Array.from({ length: n }, (_, i) => lo * Math.pow(hi / lo, n === 1 ? 0 : i / (n - 1)));
}

/** The EQ's biggest boost above 0 dB on either channel (what can push a song into clipping). */
export function maxBoostDb(bands: Band[], preampDb: number, sampleRate = 48_000): number {
  // A narrow band's peak sits between the grid's points: check its own frequency too.
  const freqs = [...logFrequencies(256), ...bands.map((b) => b.freq)];
  const peak = Math.max(
    ...responseDb(bands, preampDb, freqs, sampleRate, "left"),
    ...responseDb(bands, preampDb, freqs, sampleRate, "right"),
  );
  return Math.max(0, peak);
}
