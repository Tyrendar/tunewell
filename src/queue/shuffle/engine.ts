import type { SourceTrack } from "../../sources";
import type { QueueItem, Shuffler } from "../queue";
import { discoveryOrder } from "./discovery";
import { smartOrder, type SmartContext } from "./smart";

/**
 * The shuffle engine (Android): how "up next" is ordered when shuffle is on. Pure functions
 * with a seeded random source, so an order can be reproduced (and tested).
 *
 *  - Classic: Fisher–Yates. Every song once before any repeats; nothing else considered.
 *  - Smart: weighted by your taste and history, artists spaced out (smart.ts).
 *  - Discovery: Smart with suggested songs mixed in, marked (discovery.ts).
 *
 * The desktop app keeps its own shuffle (queue.ts shuffleFresh); this engine is Android's.
 */

export type ShuffleMode = "classic" | "smart" | "discovery";

export const SHUFFLE_MODES: ShuffleMode[] = ["classic", "smart", "discovery"];

/** Modes that can be picked. */
export const AVAILABLE_MODES: ReadonlySet<ShuffleMode> = new Set(["classic", "smart", "discovery"]);

export interface ShuffleState {
  mode: ShuffleMode;
  /** Seeds the random order; a new one each time shuffling starts. */
  seed: number;
  /** Rounds through the list (repeat): round n is ordered with seed + n. */
  cycle: number;
}

/** A small, fast seeded random source (mulberry32): the same seed gives the same numbers. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh seed (32-bit). */
export const newSeed = (random: () => number = Math.random) => Math.floor(random() * 4294967296) >>> 0;

const trackId = (t: SourceTrack) => `${t.source}:${t.sourceId}`;

/** Fisher–Yates: every order equally likely. */
export function fisherYates<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Classic: a uniformly random order of the songs. A song listed twice (or the one already
 * playing, `before`) plays its second time only after every other song, so a round has no
 * repeats.
 */
export function classicOrder(list: QueueItem[], before: QueueItem[], random: () => number): QueueItem[] {
  const seen = new Set(before.map((i) => trackId(i.track)));
  const unique: QueueItem[] = [];
  const repeats: QueueItem[] = [];
  for (const item of list) {
    const id = trackId(item.track);
    (seen.has(id) ? repeats : unique).push(item);
    seen.add(id);
  }
  return [...fisherYates(unique, random), ...fisherYates(repeats, random)];
}

/**
 * The shuffler for a mode and round (what the queue calls to order "up next"). Smart needs
 * `context` (your taste and history); without it, it orders like Classic.
 */
export function shufflerFor(state: ShuffleState, context?: SmartContext): Shuffler {
  const random = seededRandom((state.seed + state.cycle * 0x9e3779b1) >>> 0);
  if (state.mode === "smart" && context) return (list, before) => smartOrder(list, before, random, context);
  if (state.mode === "discovery" && context) {
    const tag = `sg${state.seed.toString(36)}.${state.cycle}`;
    return (list, before) => discoveryOrder(list, before, random, context, tag);
  }
  return (list, before) => classicOrder(list, before, random);
}
