import type { SourceTrack } from "../sources";
import type { ImportedTrack } from "./types";

/**
 * Finds which playable track (from the music source's search) is the song an import
 * describes. Knows nothing about Spotify or YouTube: it compares titles, artists,
 * durations and versions (live, remix, acoustic, ...).
 */

export type MatchStatus = "matched" | "uncertain" | "notFound";

export interface ScoredCandidate {
  track: SourceTrack;
  /** 0..1 */
  score: number;
}

export const MATCHED_AT = 0.85;
export const UNCERTAIN_AT = 0.55;
const WEIGHTS = { title: 0.45, artist: 0.3, duration: 0.15, version: 0.1 };

/** Version labels, by the words that signal them. "Major" ones make it a different recording. */
const VERSIONS: { tag: string; major: boolean; words: RegExp }[] = [
  { tag: "remix", major: true, words: /\b(remix|rmx|mix|bootleg|flip)\b/ },
  { tag: "live", major: true, words: /\b(live|concert|in session|bbc session)\b/ },
  { tag: "acoustic", major: true, words: /\b(acoustic|unplugged)\b/ },
  { tag: "instrumental", major: true, words: /\binstrumental\b/ },
  { tag: "demo", major: true, words: /\bdemo\b/ },
  { tag: "cover", major: true, words: /\b(cover|tribute)\b/ },
  { tag: "karaoke", major: true, words: /\b(karaoke|backing track)\b/ },
  { tag: "sped up", major: true, words: /\b(sped up|speed up|nightcore)\b/ },
  { tag: "slowed", major: true, words: /\b(slowed|reverb)\b/ },
  { tag: "a cappella", major: true, words: /\b(a ?cappella|acapella|vocals only)\b/ },
  { tag: "extended", major: true, words: /\bextended\b/ },
  { tag: "remaster", major: false, words: /\b(remaster(ed)?|\d{4} remaster)\b/ },
  { tag: "edit", major: false, words: /\b(radio edit|edit|single version|album version|mono|stereo)\b/ },
];

/** Lower case, no accents, "&" as "and", only letters/digits/spaces. */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Splits "Song (feat. X) - Live at Y [Remastered]" into its base title, versions and featured artists. */
export function parseTitle(title: string): { base: string; versions: Set<string>; featured: string[] } {
  const versions = new Set<string>();
  const featured: string[] = [];
  let rest = title;
  // Featured artists: "(feat. X)", "[ft. X]", " feat. X", " with X)" in brackets.
  rest = rest.replace(/[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]/gi, (_, who: string) => {
    featured.push(...who.split(/,|&| and /i).map((s) => s.trim()).filter(Boolean));
    return " ";
  });
  rest = rest.replace(/\s(?:feat\.?|ft\.?|featuring)\s+(.+)$/i, (_, who: string) => {
    featured.push(...who.split(/,|&| and /i).map((s) => s.trim()).filter(Boolean));
    return " ";
  });
  // Bracketed or " - " suffix parts that name a version are removed from the base title.
  const parts = [...rest.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1]);
  const dash = rest.match(/\s[-–—]\s(.+)$/);
  if (dash) parts.push(dash[1]);
  for (const part of parts) {
    const n = normalize(part);
    const found = VERSIONS.filter((v) => v.words.test(n));
    if (found.length > 0) {
      found.forEach((v) => versions.add(v.tag));
      rest = rest.replace(part, " ");
    }
  }
  if (dash && VERSIONS.some((v) => v.words.test(normalize(dash[1])))) rest = rest.replace(/\s[-–—]\s.*$/, " ");
  const base = normalize(rest.replace(/[()[\]]/g, " "));
  return { base, versions, featured };
}

const bigrams = (s: string) => {
  const t = ` ${s} `;
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
};

/** 0..1: how alike two normalised strings are (tolerates typos and word order). */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = new Set(a.split(" "));
  const tb = new Set(b.split(" "));
  const shared = [...ta].filter((w) => tb.has(w)).length;
  const words = (2 * shared) / (ta.size + tb.size);
  const ba = bigrams(a);
  const bb = bigrams(b);
  const pool = [...bb];
  let common = 0;
  for (const g of ba) {
    const i = pool.indexOf(g);
    if (i >= 0) {
      common++;
      pool.splice(i, 1);
    }
  }
  const chars = (2 * common) / (ba.length + bb.length);
  return Math.max(words, chars);
}

function artistScore(wanted: string[], candidate: SourceTrack): number {
  const cand = normalize(candidate.artist ?? "");
  const candTitle = normalize(candidate.title);
  const one = (name: string) => {
    const n = normalize(name);
    if (!n) return 0;
    if (cand && (cand === n || ` ${cand} `.includes(` ${n} `))) return 1;
    if (` ${candTitle} `.includes(` ${n} `)) return 0.8; // "Artist - Song" style uploads
    return cand ? similarity(n, cand) : 0;
  };
  if (wanted.length === 0) return 0.5;
  const first = one(wanted[0]);
  const any = Math.max(...wanted.map(one));
  return Math.max(first, 0.85 * any);
}

function durationScore(a: number | null, b: number | null): number {
  if (!a || !b) return 0.5; // unknown: neither helps nor hurts much
  const off = Math.abs(a - b) / 1000;
  if (off <= 2) return 1;
  if (off <= 5) return 0.9;
  if (off <= 10) return 0.6;
  if (off <= 20) return 0.3;
  return 0;
}

function versionScore(wanted: Set<string>, found: Set<string>): number {
  const major = (s: Set<string>) => new Set([...s].filter((t) => VERSIONS.find((v) => v.tag === t)?.major));
  const mw = major(wanted);
  const mf = major(found);
  if ([...mf].some((t) => !mw.has(t))) return 0; // e.g. a live or karaoke version nobody asked for
  if ([...mw].some((t) => !mf.has(t))) return 0.2; // asked for a remix, got the original
  const sameMinor = [...wanted].every((t) => found.has(t)) && [...found].every((t) => wanted.has(t));
  return sameMinor ? 1 : 0.9;
}

/** How well a candidate fits the imported song (0..1), and its parts (for tests and tuning). */
export function scoreCandidate(song: ImportedTrack, candidate: SourceTrack) {
  const wanted = parseTitle(song.title);
  const found = parseTitle(candidate.title);
  const title = similarity(wanted.base, found.base);
  const artist = artistScore([...song.artists, ...wanted.featured], candidate);
  const duration = durationScore(song.durationMs, candidate.durationMs);
  const version = versionScore(wanted.versions, found.versions);
  const score =
    WEIGHTS.title * title + WEIGHTS.artist * artist + WEIGHTS.duration * duration + WEIGHTS.version * version;
  return { score, title, artist, duration, version };
}

/** Ranks the candidates and decides whether the best one is a confident match. */
export function rankCandidates(song: ImportedTrack, candidates: SourceTrack[]): { status: MatchStatus; ranked: ScoredCandidate[] } {
  const scored = candidates
    .map((track) => ({ track, parts: scoreCandidate(song, track) }))
    .sort((a, b) => b.parts.score - a.parts.score);
  const ranked = scored.map(({ track, parts }) => ({ track, score: parts.score }));
  const best = scored[0];
  if (!best || best.parts.score < UNCERTAIN_AT) return { status: "notFound", ranked };
  // Confident only if title, artist and length all agree (the same recording is within a few
  // seconds; a big difference means another edit or recording, worth a look).
  const { title, artist, duration } = best.parts;
  const confident = best.parts.score >= MATCHED_AT && title >= 0.75 && artist >= 0.6 && duration >= 0.5;
  return { status: confident ? "matched" : "uncertain", ranked };
}

/** What to search for: the base title and first artist, plus any version the song is. */
export function searchQuery(song: ImportedTrack): string {
  const { base, versions } = parseTitle(song.title);
  const extra = [...versions].filter((t) => VERSIONS.find((v) => v.tag === t)?.major);
  return [base || normalize(song.title), song.artists[0] ? normalize(song.artists[0]) : "", ...extra].filter(Boolean).join(" ");
}
