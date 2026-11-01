import type { SourceTrack } from "../../sources";
import { artistKey, artistsOf, trackKey, type TasteProfile } from "../../recommendations/profile";
import type { QueueItem } from "../queue";
import type { DiscoveryLevel, ShuffleWeights } from "./settings";
import { fisherYates } from "./engine";

/**
 * Smart Shuffle: a random order that leans toward what you like and haven't heard lately,
 * and keeps the same artist from coming round again too soon.
 *
 * Each song gets a weight from its signals (all 0..1, combined by the weights in the
 * shuffle settings), and songs are drawn one at a time, at random, in proportion to their
 * weight: likely songs tend to come earlier, but any song can come anywhere, and every
 * song plays once in a round. Nothing is ever ruled out: a skipped song or one heard an
 * hour ago only comes later on average.
 *
 *  - taste: how much you like the song's artist (Taste DNA);
 *  - preference: the song itself: favorite, plays, playlists (capped, so favorites lean
 *    the order but can't take it over);
 *  - recency: not heard within the "avoid repeats" window (heard longer ago counts more);
 *  - novelty: songs you've hardly played get a nudge;
 *  - artist diversity: an artist just placed waits (at least `artistSeparation` songs
 *    between two of theirs when the list allows it), then comes back gradually;
 *  - session diversity: artists heard a lot this session, or already a lot this round, wait.
 *
 * Skips lower a song's weight, fading over a month; songs from the same album aren't put
 * back to back.
 */

export interface SmartContext {
  now: number;
  profile: TasteProfile | null;
  /** When the song was last heard (any time we know of). */
  lastHeard(track: SourceTrack): number | undefined;
  /** What played before in this session, oldest first (the queue's history). */
  recent: QueueItem[];
  artistSeparation: number;
  avoidRepeatsDays: number;
  weights: ShuffleWeights;
  /** Discovery: songs you might like (your recommendations, best first), and how many to mix in. */
  suggestions?(): SourceTrack[];
  discovery?: DiscoveryLevel;
  /** Discovery: songs you've said not to suggest (left out of your taste). */
  excluded?(track: SourceTrack): boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Every song keeps at least this much weight, so none is left for last every time. */
const FLOOR = 0.2;
/** One skip: the song's weight × 1/(1 + SKIP); skips fade with this half-life. */
const SKIP = 0.5;
const MAX_SKIPS = 5;
const SKIP_HALF_LIFE_MS = 30 * DAY_MS;
/** A song from the album just placed. */
const SAME_ALBUM = 0.3;
/** Session diversity looks back this many songs (played and placed). */
const SESSION_WINDOW = 20;
/** An artist who was all of the last songs: weight × (1 − SESSION × the session weight). */
const SESSION = 6;

/** Preference from the song's taste score (unbounded) to 0..1: a favorite alone is about half. */
const preferenceOf = (score: number) => 1 - Math.exp(-Math.max(0, score) / 4);

export interface SongFactors {
  taste: number;
  preference: number;
  recency: number;
  novelty: number;
  /** Multiplies the weight: 1 without skips. */
  skip: number;
}

const artistScores = new WeakMap<TasteProfile, Map<string, number>>();
function artistScore(profile: TasteProfile, name: string): number {
  let scores = artistScores.get(profile);
  if (!scores) artistScores.set(profile, (scores = new Map(profile.artists.map((a) => [artistKey(a.name), a.score]))));
  return scores.get(artistKey(name)) ?? 0;
}

/** A song's static signals (those that don't depend on where it lands in the order). */
export function songFactors(track: SourceTrack, ctx: SmartContext): SongFactors {
  const key = trackKey(track);
  const scored = ctx.profile?.byKey.get(key);
  const signals = scored?.signals;
  const topArtist = ctx.profile?.artists[0]?.score ?? 0;
  const profile = ctx.profile;
  const liked = profile ? Math.max(0, ...artistsOf(track.artist).map((a) => artistScore(profile, a))) : 0;
  const heard = Math.max(ctx.lastHeard(track) ?? 0, signals?.track.lastPlayedAt ?? 0);
  const window = ctx.avoidRepeatsDays * DAY_MS;
  const skips = signals
    ? Math.min(signals.skips, MAX_SKIPS) * (signals.lastSkippedAt ? 0.5 ** ((ctx.now - signals.lastSkippedAt) / SKIP_HALF_LIFE_MS) : 1)
    : 0;
  return {
    taste: topArtist > 0 ? Math.sqrt(liked / topArtist) : 0,
    preference: scored ? preferenceOf(scored.score) : 0,
    recency: heard > 0 ? Math.min(1, Math.max(0, (ctx.now - heard) / window)) : 1,
    novelty: 1 / (1 + (signals?.totalPlays ?? 0)),
    skip: 1 / (1 + SKIP * skips),
  };
}

/** A song's weight before artist and session spacing. */
export function baseWeight(f: SongFactors, w: ShuffleWeights): number {
  const s = w.taste * f.taste + w.preference * f.preference + w.recency * f.recency + w.novelty * f.novelty;
  return (FLOOR + s) ** 2 * f.skip;
}

/** The main artist (spacing is by them); songs without one aren't spaced. */
const artistOf = (item: QueueItem) => {
  const a = artistsOf(item.track.artist)[0];
  return a ? artistKey(a) : `?${item.uid}`;
};
const albumOf = (item: QueueItem) => (item.track.album ? `${artistOf(item)}\n${item.track.album.toLowerCase()}` : null);

interface Bucket {
  artist: string;
  items: { item: QueueItem; weight: number }[];
  total: number;
  /** Position it was last placed at (negative: from what played before). */
  lastAt: number;
  /** Their songs among the last SESSION_WINDOW (played and placed). */
  inSession: number;
}

/**
 * Smart order for `list`; `before` plays ahead of it (the song playing now). A song listed
 * twice (or already playing) plays its second time after all the others, as in Classic.
 */
export function smartOrder(list: QueueItem[], before: QueueItem[], random: () => number, ctx: SmartContext): QueueItem[] {
  const seen = new Set(before.map((i) => trackKey(i.track)));
  const unique: QueueItem[] = [];
  const repeats: QueueItem[] = [];
  for (const item of list) {
    const id = trackKey(item.track);
    (seen.has(id) ? repeats : unique).push(item);
    seen.add(id);
  }

  const w = ctx.weights;
  const byArtist = new Map<string, Bucket>();
  for (const item of unique) {
    const weight = baseWeight(songFactors(item.track, ctx), w);
    const artist = artistOf(item);
    const b = byArtist.get(artist) ?? { artist, items: [], total: 0, lastAt: -Infinity, inSession: 0 };
    b.items.push({ item, weight });
    b.total += weight;
    byArtist.set(artist, b);
  }
  // Artists with songs left (emptied ones drop out).
  const live = [...byArtist.values()];

  // What played before counts toward spacing: the history, then the song playing now.
  const earlier = [...ctx.recent, ...before].slice(-SESSION_WINDOW);
  const window: string[] = earlier.map(artistOf);
  earlier.forEach((item, i) => {
    const b = byArtist.get(artistOf(item));
    if (b) (b.lastAt = i - earlier.length), b.inSession++;
  });
  let lastAlbum = earlier.length > 0 ? albumOf(earlier[earlier.length - 1]) : null;

  const sep = ctx.artistSeparation;
  const odds = new Float64Array(live.length);
  const out: QueueItem[] = [];
  for (let pos = 0; live.length > 0; pos++) {
    const sessionLength = Math.min(SESSION_WINDOW, window.length);
    let total = 0;
    for (let i = 0; i < live.length; i++) {
      const b = live[i];
      const gap = pos - b.lastAt;
      // Too soon: within the last `sep` songs.
      if (gap <= sep) {
        odds[i] = 0;
        continue;
      }
      const diversity = Number.isFinite(gap) ? Math.min(1, gap / (2 * sep + 2)) : 1;
      // Share of the last songs that were this artist's (1: all of them).
      const share = sessionLength > 0 ? b.inSession / sessionLength : 0;
      const factor = (1 - 2 * w.artistDiversity * (1 - diversity)) * (1 - Math.min(0.9, SESSION * w.sessionDiversity * share));
      odds[i] = b.total * Math.max(0.05, factor);
      total += odds[i];
    }
    let at: number;
    if (total > 0) {
      at = pickIndex(odds, live.length, total, random);
    } else {
      // Not enough artists left to keep them apart: the one placed longest ago goes.
      at = 0;
      for (let i = 1; i < live.length; i++) if (live[i].lastAt < live[at].lastAt) at = i;
    }
    const b = live[at];

    const choices = b.items.map((c) => c.weight * (lastAlbum && albumOf(c.item) === lastAlbum ? SAME_ALBUM : 1));
    const k = pickIndex(choices, choices.length, choices.reduce((x, y) => x + y, 0), random);
    const [chosen] = b.items.splice(k, 1);
    b.total -= chosen.weight;
    b.lastAt = pos;
    if (b.items.length === 0) live.splice(at, 1);
    window.push(b.artist);
    b.inSession++;
    if (window.length > SESSION_WINDOW) {
      const gone = byArtist.get(window[window.length - 1 - SESSION_WINDOW]);
      if (gone) gone.inSession--;
    }
    lastAlbum = albumOf(chosen.item);
    out.push(chosen.item);
  }
  return [...out, ...fisherYates(repeats, random)];
}

/** An index into `odds` (the first `n`) at random, in proportion to its value. */
function pickIndex(odds: ArrayLike<number>, n: number, total: number, random: () => number): number {
  let r = random() * total;
  let last = 0;
  for (let i = 0; i < n; i++) {
    if (odds[i] <= 0) continue;
    r -= odds[i];
    last = i;
    if (r < 0) return i;
  }
  return last; // rounding: the last one with any chance
}
