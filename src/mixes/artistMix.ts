import { artistKey, artistsOf, trackKey } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";
import { perArtist, seededShuffle, spreadArtists, unique } from "./build";

/**
 * A playlist made from artists you pick (Android): their songs, and songs by artists like them,
 * as much of each as you choose.
 */

/** How much of the playlist is the picked artists' own songs. */
export type MixBalance = "focus" | "balanced" | "discover";
export const BALANCE_SHARE: Record<MixBalance, number> = { focus: 0.7, balanced: 0.45, discover: 0.25 };
export const BALANCE_LABELS: Record<MixBalance, string> = {
  focus: "Mostly these artists",
  balanced: "Balanced",
  discover: "Mostly similar artists",
};
export const LENGTHS = [25, 50, 100] as const;
/** Similar artists' songs: at most this many each. */
const PER_SIMILAR_ARTIST = 3;

/** What was found for one picked artist. */
export interface PickedArtist {
  name: string;
  /** Their songs, best known first (popular, then from their albums). */
  songs: SourceTrack[];
  /** Songs like theirs: radios of their best songs, and similar artists' popular songs. */
  like: SourceTrack[];
}

const mainArtist = (t: SourceTrack) => artistKey(artistsOf(t.artist)[0] ?? "");

/** One from each list in turn, until `n` (or the lists run out). */
function roundRobin<T>(lists: T[][], n: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < n && lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length && out.length < n) out.push(l[i]);
  return out;
}

/**
 * The playlist: the picked artists' songs (each in turn, best known first) as `balance` says,
 * the rest by similar artists (a few each, none of the picked ones'), mixed so no artist's
 * songs come together. Songs you don't want (`unwanted`) are left out. `seed` varies it.
 * `only`: nothing but the picked artists' songs (as many as they have, up to `length`).
 */
export function artistMix(
  picked: PickedArtist[], length: number, balance: MixBalance, unwanted: (t: SourceTrack) => boolean, seed: number, only = false,
): SourceTrack[] {
  const pickedKeys = new Set(picked.map((p) => artistKey(p.name)));
  const ownWanted = Math.round(length * BALANCE_SHARE[balance]);
  // A little variety each time: their best known first, but not always in the same order.
  const own = unique(roundRobin(picked.map((p) => seededShuffle(unique(p.songs).slice(0, 12), seed).concat(unique(p.songs).slice(12)).filter((t) => !unwanted(t))), length));
  const similar = only ? [] : perArtist(
    unique(roundRobin(picked.map((p) => seededShuffle(p.like, seed + 1)), length * 4)).filter((t) => !pickedKeys.has(mainArtist(t)) && !unwanted(t)),
    PER_SIMILAR_ARTIST,
  );
  // Too few of one kind: the other makes up the length.
  const takeOwn = Math.min(own.length, Math.max(ownWanted, length - similar.length));
  const chosen = [...own.slice(0, takeOwn), ...similar.slice(0, length - takeOwn)];
  return spreadArtists(seededShuffle(unique(chosen), seed + 2));
}

/** "Portishead Mix", "Portishead & Massive Attack Mix", "Portishead, Massive Attack & more Mix". */
export function mixName(names: string[]): string {
  if (names.length === 0) return "My mix";
  if (names.length === 1) return `${names[0]} Mix`;
  if (names.length === 2) return `${names[0]} & ${names[1]} Mix`;
  return `${names[0]}, ${names[1]} & more Mix`;
}

/** Song keys, for checking what's in a mix. */
export const keysOf = (tracks: SourceTrack[]) => new Set(tracks.map(trackKey));
