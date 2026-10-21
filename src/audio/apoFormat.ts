import { clampBand, LIMITS, type Band, type BandChannel, type BandType } from "./eq";

/**
 * Equalizer APO's text format (what Peace saves and AutoEQ publishes), so a headphone
 * correction or a Peace preset can be pasted in, and the advanced EQ copied out:
 *
 *   Preamp: -6.2 dB
 *   Filter 1: ON PK Fc 105 Hz Gain 5.5 dB Q 0.70
 *   Channel: L
 *   Filter 2: ON HSC Fc 8000 Hz Gain -3 dB Q 0.71
 *
 * Filters after "Channel: L" (or R) change that channel only, until the next Channel line.
 */

export interface ParsedApo {
  preampDb: number;
  bands: Band[];
  /** Lines that couldn't be used, with why (shown to the person). */
  skipped: string[];
}

const TYPES: Record<string, BandType> = {
  PK: "peaking", PEQ: "peaking", MODAL: "peaking",
  LS: "lowshelf", LSC: "lowshelf", LSQ: "lowshelf",
  HS: "highshelf", HSC: "highshelf", HSQ: "highshelf",
  LP: "lowpass", LPQ: "lowpass",
  HP: "highpass", HPQ: "highpass",
  NO: "notch",
};
const TYPE_CODES: Record<BandType, string> = {
  peaking: "PK", lowshelf: "LSC", highshelf: "HSC", lowpass: "LPQ", highpass: "HPQ", notch: "NO",
};
/** APO's defaults when a filter has no Q: shelves and pass filters at Butterworth. */
const DEFAULT_Q = 0.7071;
const NUM = String.raw`([-+]?\d+(?:[.,]\d+)?)`;

const num = (s: string) => Number(s.replace(",", "."));

/** Q from a bandwidth in octaves (APO's "BW Oct"). */
export const octavesToQ = (n: number) => Math.sqrt(2 ** n) / (2 ** n - 1);

export function parseApo(text: string, newId: () => string): ParsedApo {
  let preampDb = 0;
  let channel: BandChannel | null = "both";
  const bands: Band[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [, key = "", rest = ""] = /^([A-Za-z]+)\s*\d*\s*:\s*(.*)$/.exec(line) ?? [];
    switch (key.toLowerCase()) {
      case "preamp": {
        const m = new RegExp(`^${NUM}\\s*dB`, "i").exec(rest);
        if (m) preampDb = Math.min(LIMITS.preampDb.max, Math.max(LIMITS.preampDb.min, num(m[1])));
        else skipped.push(`${line} (no dB value)`);
        break;
      }
      case "channel": {
        const names = rest.toUpperCase().split(/\s+/).filter(Boolean);
        channel =
          names.includes("ALL") || (names.includes("L") && names.includes("R")) ? "both"
          : names.length === 1 && names[0] === "L" ? "left"
          : names.length === 1 && names[0] === "R" ? "right"
          : null; // centre, surround...: a stereo player has none
        break;
      }
      case "filter": {
        const band = parseFilter(rest, channel, newId);
        if (typeof band === "string") skipped.push(`${line} (${band})`);
        else if (band) bands.push(band);
        break;
      }
      default:
        skipped.push(`${line} (not supported)`);
    }
  }
  if (bands.length > LIMITS.bands) {
    skipped.push(`${bands.length - LIMITS.bands} filters past the first ${LIMITS.bands}`);
    bands.length = LIMITS.bands;
  }
  return { preampDb, bands, skipped };
}

/** A band, null for a filter that's switched off in APO, or why it can't be used. */
function parseFilter(rest: string, channel: BandChannel | null, newId: () => string): Band | null | string {
  const m = /^(ON|OFF)\s+([A-Za-z]+)\b(.*)$/i.exec(rest.trim());
  if (!m) return "not understood";
  if (channel === null) return "not a left or right channel";
  const type = TYPES[m[2].toUpperCase()];
  if (!type) return `filter type ${m[2]} isn't supported`;
  const params = m[3];
  const fc = new RegExp(`Fc\\s+${NUM}\\s*Hz`, "i").exec(params);
  if (!fc) return "no frequency";
  const gain = new RegExp(`Gain\\s+${NUM}\\s*dB`, "i").exec(params);
  const q = new RegExp(`\\bQ\\s+${NUM}`, "i").exec(params);
  const bw = new RegExp(`BW\\s+Oct\\s+${NUM}`, "i").exec(params);
  const band: Band = clampBand({
    id: newId(),
    type,
    freq: num(fc[1]),
    gainDb: gain ? num(gain[1]) : 0,
    q: q ? num(q[1]) : bw ? octavesToQ(num(bw[1])) : type === "peaking" || type === "notch" ? 1.41 : DEFAULT_Q,
    channel,
    enabled: m[1].toUpperCase() === "ON",
  });
  return band;
}

const fmt = (v: number, digits: number) => String(Number(v.toFixed(digits)));

/** The advanced EQ as APO text (Peace and Equalizer APO read it back). */
export function toApo(preampDb: number, bands: Band[]): string {
  const lines = [`Preamp: ${fmt(preampDb, 1)} dB`];
  let channel: BandChannel = "both";
  bands.forEach((b, i) => {
    if (b.channel !== channel) {
      lines.push(`Channel: ${b.channel === "both" ? "all" : b.channel === "left" ? "L" : "R"}`);
      channel = b.channel;
    }
    const gain = b.type === "peaking" || b.type === "lowshelf" || b.type === "highshelf" ? ` Gain ${fmt(b.gainDb, 1)} dB` : "";
    lines.push(`Filter ${i + 1}: ${b.enabled ? "ON" : "OFF"} ${TYPE_CODES[b.type]} Fc ${fmt(b.freq, 1)} Hz${gain} Q ${fmt(b.q, 2)}`);
  });
  return lines.join("\n");
}
