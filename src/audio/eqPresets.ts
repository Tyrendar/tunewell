import type { Band } from "./eq";

/**
 * The simple equalizer: ten fixed bands, an octave apart, like a hi-fi's graphic EQ.
 * Each is a peaking filter one octave wide (Q 1.41), so neighbours blend into a smooth curve.
 */

export const GRAPHIC_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const GRAPHIC_Q = 1.41;
/** The simple EQ's sliders go this far each way (dB). */
export const GRAPHIC_RANGE = 12;
export const GRAPHIC_STEP = 0.5;

export const FLAT: number[] = GRAPHIC_FREQS.map(() => 0);

/** The ten sliders as filters. A slider at 0 dB is off (it would change nothing). */
export function graphicBands(gains: number[]): Band[] {
  return GRAPHIC_FREQS.map((freq, i) => ({
    id: `g${i}`,
    type: "peaking",
    freq,
    gainDb: gains[i] ?? 0,
    q: GRAPHIC_Q,
    channel: "both",
    enabled: (gains[i] ?? 0) !== 0,
  }));
}

export const formatFreq = (hz: number) =>
  hz >= 1000 ? `${Number((hz / 1000).toFixed(hz >= 10_000 ? 1 : 2))}k` : `${Math.round(hz)}`;

export interface SimplePreset {
  name: string;
  gains: number[];
}

/** Starting points: dB per band, 31 Hz ... 16 kHz. */
export const SIMPLE_PRESETS: SimplePreset[] = [
  { name: "Flat", gains: FLAT },
  { name: "Bass boost", gains: [6, 5, 4, 2, 0.5, 0, 0, 0, 0, 0] },
  { name: "Bass cut", gains: [-6, -5, -4, -2, -0.5, 0, 0, 0, 0, 0] },
  { name: "Treble boost", gains: [0, 0, 0, 0, 0, 0.5, 2, 4, 5, 6] },
  { name: "Treble cut", gains: [0, 0, 0, 0, 0, -0.5, -2, -4, -5, -6] },
  { name: "Vocal", gains: [-2, -2, -1, 0, 2, 3.5, 3.5, 2, 0, -1] },
  { name: "Spoken word", gains: [-5, -4, -2, 0, 2, 3.5, 4, 3, 1, -1] },
  { name: "Rock", gains: [5, 4, 2, -1, -2, -1, 1, 3, 4, 4.5] },
  { name: "Pop", gains: [-1, 0, 2, 3, 3.5, 2.5, 1, 0, -0.5, -1] },
  { name: "Hip-hop", gains: [5, 4.5, 2, 2.5, -1, -1, 1, 0, 1.5, 2.5] },
  { name: "Electronic", gains: [5, 4, 1.5, 0, -2, 1, 0, 1.5, 4, 5] },
  { name: "Jazz", gains: [3, 2, 1, 2, -1.5, -1.5, 0, 1, 2, 3] },
  { name: "Classical", gains: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4] },
  { name: "Acoustic", gains: [3, 3, 2, 1, 1, 1, 2, 3, 2, 1] },
  { name: "Late night", gains: [4, 3, 1, 0, -1, 0, 0, 1, 3, 4] },
];

/** The preset these gains are, if any (moving any slider makes it "Custom"). */
export function presetFor(gains: number[]): string | null {
  return SIMPLE_PRESETS.find((p) => p.gains.every((g, i) => g === (gains[i] ?? 0)))?.name ?? null;
}
