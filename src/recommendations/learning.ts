import { invoke } from "@tauri-apps/api/core";
import type { Pool, RecOrigin } from "./engine";

export type { RecOrigin };

/**
 * Learning from recommendations (Android): what happens to the songs recommended to you,
 * and what that says about which kinds of recommendation work for you.
 *
 * Every song played from a recommendation keeps where it came from (its source: a radio of a
 * song you love, a similar artist, exploration, a genre section, Discovery shuffle), and how
 * it went: played (heard 30 s or more), skipped within seconds, skipped later, or saved
 * (favourite or playlist). From those outcomes, each source, and each genre of the new music,
 * gets an acceptance rate; how far it is from your overall rate moves its songs up or down,
 * and how much "Recommended for you" explores follows how often you take to new artists.
 *
 * Small and explainable on purpose: counts with a prior (a few outcomes don't swing anything),
 * older outcomes fading. It adapts as you listen; nothing leaves the device.
 */

export type Outcome = "played" | "quick_skip" | "skip" | "saved";

export interface OutcomeRecord {
  at: number;
  /** The song (source:id). */
  key: string;
  origin: RecOrigin;
  /** Main tags of its artist when it was played (genres, moods). */
  tags: string[];
  /** Its artist was new to you. */
  isNew: boolean;
  outcome: Outcome;
}

const DAY = 24 * 60 * 60 * 1000;

export const LEARNING = {
  halfLife: 60 * DAY,
  /** How much each outcome says (accepted: positive weight; rejected: negative). */
  value: { played: 1, saved: 2, quick_skip: -1, skip: -0.5 } as Record<Outcome, number>,
  /** Prior: as if this many outcomes at your overall rate were already in (keeps early swings small). */
  prior: 4,
  /** Adjustments are kept within these bounds. */
  min: 0.5,
  max: 1.6,
  /** Outcomes kept (the newest). */
  keep: 2000,
};

interface Tally {
  yes: number;
  no: number;
}

const add = (t: Tally, value: number, w: number) => (value > 0 ? (t.yes += value * w) : (t.no += -value * w));
const rate = (t: Tally, prior: number, base: number) => (t.yes + prior * base) / (t.yes + t.no + prior);
const clamp = (n: number) => Math.min(LEARNING.max, Math.max(LEARNING.min, n));

/** What's been learned: multipliers around 1 (above: works for you; below: doesn't). */
export interface Learned {
  /** Outcomes counted (faded). */
  seen: number;
  /** Your overall acceptance rate (0..1). */
  overall: number;
  bySource: Partial<Record<RecOrigin, { rate: number; weight: number; seen: number }>>;
  /** For new music only: how its genres go down with you. */
  byTag: Record<string, { rate: number; weight: number; seen: number }>;
  /** How many of each pool "Recommended for you" takes (familiar, adjacent, explore). */
  mix: Record<Pool, number>;
}

export const BASE_MIX: Record<Pool, number> = { familiar: 14, adjacent: 4, explore: 2 };
/** A tag needs this many (faded) outcomes before it moves anything. */
const TAG_MIN = 3;

export function learn(records: OutcomeRecord[], now: number): Learned {
  const all: Tally = { yes: 0, no: 0 };
  const sources = new Map<RecOrigin, Tally>();
  const tags = new Map<string, Tally>();
  const newMusic: Tally = { yes: 0, no: 0 };
  for (const r of records) {
    const w = 0.5 ** (Math.max(0, now - r.at) / LEARNING.halfLife);
    const v = LEARNING.value[r.outcome];
    add(all, v, w);
    const s = sources.get(r.origin) ?? { yes: 0, no: 0 };
    add(s, v, w);
    sources.set(r.origin, s);
    if (r.isNew) {
      add(newMusic, v, w);
      for (const tag of r.tags) {
        const t = tags.get(tag) ?? { yes: 0, no: 0 };
        add(t, v, w);
        tags.set(tag, t);
      }
    }
  }
  const seen = all.yes + all.no;
  // Before anything is known, assume half of recommendations go down well.
  const overall = rate(all, 2, 0.5);
  const bySource: Learned["bySource"] = {};
  for (const [origin, t] of sources) {
    const r = rate(t, LEARNING.prior, overall);
    bySource[origin] = { rate: round(r), weight: round(clamp(r / overall)), seen: round(t.yes + t.no) };
  }
  const newRate = rate(newMusic, LEARNING.prior, overall);
  const byTag: Learned["byTag"] = {};
  for (const [tag, t] of tags) {
    if (t.yes + t.no < TAG_MIN) continue;
    const r = rate(t, LEARNING.prior, newRate);
    byTag[tag] = { rate: round(r), weight: round(clamp(r / newRate)), seen: round(t.yes + t.no) };
  }
  // Exploration follows how new music goes down: taken to it, more; skipping it, less.
  const explore = clamp(newRate / overall);
  const adjacent = Math.round(BASE_MIX.adjacent * explore);
  const exploring = Math.round(BASE_MIX.explore * explore);
  const total = BASE_MIX.familiar + BASE_MIX.adjacent + BASE_MIX.explore;
  return {
    seen: round(seen),
    overall: round(overall),
    bySource,
    byTag,
    mix: { familiar: total - adjacent - exploring, adjacent, explore: exploring },
  };
}

/** A song's adjustment from what's been learned: its source, and (if new to you) its tags. */
export function learnedWeight(learned: Learned, origin: RecOrigin, tags: string[], isNew: boolean): number {
  const source = learned.bySource[origin]?.weight ?? 1;
  const known = isNew ? tags.map((t) => learned.byTag[t]?.weight).filter((w): w is number => w !== undefined) : [];
  const tag = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  return clamp(source * tag);
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Outcomes as they happen: a song played from a recommendation is noted when it starts, and
 * its outcome recorded once known (a counted play, a skip, a save while it's recent).
 */
export interface LearningDeps {
  load(): Promise<unknown>;
  save(records: OutcomeRecord[]): Promise<unknown>;
  now?: () => number;
}

/** A recommended song saved within this long of playing it counts as "saved". */
const SAVE_WINDOW = 2 * DAY;

export function createLearning(deps: LearningDeps) {
  const now = deps.now ?? Date.now;
  let records: OutcomeRecord[] = [];
  let loaded: Promise<void> | null = null;
  /** Songs from recommendations that have started, by library id, until their outcome is known. */
  const playing = new Map<number, Omit<OutcomeRecord, "at" | "outcome">>();
  const persist = () => void deps.save(records).catch((e) => console.warn("Couldn't save what was learned:", e));
  const record = (r: Omit<OutcomeRecord, "at" | "outcome">, outcome: Outcome) => {
    records = [...records, { ...r, at: now(), outcome }].slice(-LEARNING.keep);
    persist();
  };

  return {
    load(): Promise<void> {
      return (loaded ??= deps
        .load()
        .then((saved) => {
          if (Array.isArray(saved)) records = saved.filter(isRecord).slice(-LEARNING.keep);
        })
        .catch((e) => console.warn("Couldn't read what was learned:", e)));
    },
    records: () => records,
    learned: () => learn(records, now()),
    /** A song started playing; `from`: where it was recommended from (none: not a recommendation). */
    started(trackId: number, from: Omit<OutcomeRecord, "at" | "outcome"> | null) {
      if (from) playing.set(trackId, from);
      else playing.delete(trackId);
    },
    played(trackId: number) {
      const r = playing.get(trackId);
      if (!r) return;
      playing.delete(trackId);
      record(r, "played");
    },
    skipped(trackId: number, listenedMs: number) {
      const r = playing.get(trackId);
      if (!r) return;
      playing.delete(trackId);
      record(r, listenedMs < 10_000 ? "quick_skip" : "skip");
    },
    /** You saved a song (favourite): if it was recommended lately, that's the best outcome. */
    saved(key: string) {
      const recent = [...records].reverse().find((r) => r.key === key && now() - r.at <= SAVE_WINDOW && r.outcome !== "saved");
      if (recent) record({ key: recent.key, origin: recent.origin, tags: recent.tags, isNew: recent.isNew }, "saved");
    },
  };
}

function isRecord(v: unknown): v is OutcomeRecord {
  const r = v as OutcomeRecord;
  return !!r && typeof r.at === "number" && typeof r.key === "string" && typeof r.origin === "string" && Array.isArray(r.tags) && r.outcome in LEARNING.value;
}

export const learning = createLearning({
  load: () => invoke("state_get", { key: "learning" }),
  save: (records) => invoke("state_set", { key: "learning", value: records }),
});
