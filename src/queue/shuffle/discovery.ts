import type { SourceTrack } from "../../sources";
import { artistKey, artistsOf, trackKey } from "../../recommendations/profile";
import type { QueueItem } from "../queue";
import type { DiscoveryLevel } from "./settings";
import { smartOrder, type SmartContext } from "./smart";

/**
 * Discovery: a Smart Shuffle of your songs with songs you might like (from your
 * recommendations) mixed in, each marked as suggested. Suggestions only ever join the
 * queue: the playlist or list being played is never changed, and turning shuffle off
 * takes them out again.
 *
 * How many: about one in every `EVERY[level]` songs, never two in a row, never first (the
 * round starts with one of yours), and none by an artist just heard when another will do.
 * Never suggested: songs already in the list, ones you've left out of your taste
 * ("Don't suggest this") and ones you skip more than you play.
 */

/** One suggestion per this many songs. */
export const EVERY: Record<DiscoveryLevel, number> = { low: 8, medium: 5, high: 3 };
/** At most this many suggestions in a round. */
export const MAX_SUGGESTIONS = 30;

export function discoveryOrder(
  list: QueueItem[],
  before: QueueItem[],
  random: () => number,
  ctx: SmartContext,
  /** Makes the suggestions' queue ids unique to this shuffle and round. */
  tag: string,
): QueueItem[] {
  // Suggestions from an earlier round make way for new ones.
  const yours = smartOrder(list.filter((i) => !i.suggested), before, random, ctx);
  const every = EVERY[ctx.discovery ?? "medium"];
  const pool = suggestionPool(ctx, [...list, ...before], random);
  const wanted = Math.min(pool.length, MAX_SUGGESTIONS, Math.floor(yours.length / (every - 1)));
  if (wanted === 0) return yours;

  const recentArtists = (out: QueueItem[]) =>
    new Set(out.slice(-Math.max(1, ctx.artistSeparation)).map((i) => artistKey(artistsOf(i.track.artist)[0] ?? "")));
  const out: QueueItem[] = [];
  let used = 0;
  // Songs of yours until the next suggestion: around `every - 1`, give or take one.
  const gap = () => Math.max(1, every - 2 + Math.floor(random() * 3));
  let until = gap();
  for (const item of yours) {
    out.push(item);
    if (--until > 0 || used === wanted) continue;
    const near = recentArtists(out);
    const at = pool.findIndex((t) => !near.has(artistKey(artistsOf(t.artist)[0] ?? "")));
    const [track] = pool.splice(at >= 0 ? at : 0, 1);
    out.push({ uid: `${tag}.${used}`, track, suggested: true, origin: "discovery" });
    used++;
    until = gap();
  }
  return out;
}

/** Recommendations not in the list and not unwanted, in a random order that favours the top ones. */
function suggestionPool(ctx: SmartContext, inList: QueueItem[], random: () => number): SourceTrack[] {
  const have = new Set(inList.map((i) => trackKey(i.track)));
  const profile = ctx.profile;
  const out: SourceTrack[] = [];
  for (const t of ctx.suggestions?.() ?? []) {
    const key = trackKey(t);
    if (have.has(key) || ctx.excluded?.(t) || profile?.excludedTracks.has(key) || profile?.dislikedTracks.has(key)) continue;
    have.add(key);
    out.push(t);
  }
  // Weighted random order (Efraimidis–Spirakis): the n-th recommendation weighs 1/(1 + n/10).
  return out
    .map((t, n) => ({ t, key: random() ** (1 + n / 10) }))
    .sort((a, b) => b.key - a.key)
    .map((x) => x.t);
}
