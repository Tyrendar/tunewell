import type { SourceTrack } from "../sources";

/**
 * The play queue as one ordered list with a cursor:
 *
 *   items:  [ played ..., CURRENT, upcoming ... ]
 *                          ^ index
 *
 * Everything before `index` is history (Previous walks back through it),
 * everything after is "up next". All functions are pure: they return a new state.
 */

export type RepeatMode = "off" | "track" | "queue";

export interface QueueItem {
  /** Unique per entry, so the same song can be queued twice. */
  uid: string;
  track: SourceTrack;
}

export interface QueueState {
  items: QueueItem[];
  /** Position of the current item; -1 when the queue is empty. */
  index: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** While shuffled: item order before shuffling (uids), to restore when shuffle is turned off. */
  unshuffledOrder: string[];
}

export const EMPTY_QUEUE: QueueState = { items: [], index: -1, shuffle: false, repeat: "off", unshuffledOrder: [] };

export const current = (s: QueueState): QueueItem | null => s.items[s.index] ?? null;
export const upcoming = (s: QueueState): QueueItem[] => (s.index < 0 ? s.items : s.items.slice(s.index + 1));
export const history = (s: QueueState): QueueItem[] => (s.index < 0 ? [] : s.items.slice(0, s.index));

/** Play this now: it goes right after the current item and becomes current; upcoming items stay. */
export function playNow(s: QueueState, item: QueueItem): QueueState {
  const at = s.index + 1;
  return { ...insertAt(s, item, at), index: at };
}

/** Put this right after the current item. Starts it if nothing is current. */
export function playNext(s: QueueState, item: QueueItem): QueueState {
  if (s.index < 0) return playNow(s, item);
  return insertAt(s, item, s.index + 1);
}

/** Append to the end of the queue. Starts it if nothing is current. */
export function addToQueue(s: QueueState, item: QueueItem): QueueState {
  const next = insertAt(s, item, s.items.length);
  return s.index < 0 ? { ...next, index: next.items.length - 1 } : next;
}

/** When a song was last heard, if recently (shuffle plays those last). */
export type LastHeard = (track: SourceTrack) => number | undefined;

/**
 * Play a whole list (e.g. "Play all"): replaces "up next" with the list, starting
 * at `start`. The current item moves to history, so Previous still works.
 * With shuffle on, the starting item plays first and the rest are shuffled; with no
 * `start`, the whole list is shuffled (a song not heard recently comes first).
 */
export function playList(
  s: QueueState,
  list: QueueItem[],
  start: number | null = 0,
  random: () => number = Math.random,
  lastHeard?: LastHeard,
): QueueState {
  if (list.length === 0) return s;
  const first = clamp(start ?? 0, 0, list.length - 1);
  const head = s.index < 0 ? [] : s.items.slice(0, s.index + 1);
  const ordered = !s.shuffle
    ? list.slice(first)
    : start === null
      ? shuffleFresh(list, random, lastHeard)
      : [list[first], ...shuffleFresh([...list.slice(0, first), ...list.slice(first + 1)], random, lastHeard, [list[first]])];
  return {
    ...s,
    items: [...head, ...ordered],
    index: head.length,
    // Turning shuffle off later restores the list's own order.
    unshuffledOrder: s.shuffle ? [...head, ...list].map((i) => i.uid) : [],
  };
}

/** Append several items in order. Starts the first if nothing is current. */
export function addAllToQueue(s: QueueState, list: QueueItem[]): QueueState {
  return list.reduce(addToQueue, s);
}

/** Make an item current (e.g. picked from the queue list). Skipped items count as played. */
export function jumpTo(s: QueueState, uid: string): QueueState {
  const at = s.items.findIndex((i) => i.uid === uid);
  return at < 0 ? s : { ...s, index: at };
}

/** Remove an item. The current item can't be removed. */
export function remove(s: QueueState, uid: string): QueueState {
  const at = s.items.findIndex((i) => i.uid === uid);
  if (at < 0 || at === s.index) return s;
  return {
    ...s,
    items: s.items.filter((i) => i.uid !== uid),
    index: at < s.index ? s.index - 1 : s.index,
    unshuffledOrder: s.unshuffledOrder.filter((id) => id !== uid),
  };
}

/** Move an upcoming item to position `to` within "up next" (0 = right after the current item). */
export function moveUpcoming(s: QueueState, uid: string, to: number): QueueState {
  const next = upcoming(s);
  const from = next.findIndex((i) => i.uid === uid);
  if (from < 0) return s;
  const target = clamp(to, 0, next.length - 1);
  if (target === from) return s;
  const reordered = [...next];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(target, 0, moved);
  const head = s.index < 0 ? [] : s.items.slice(0, s.index + 1);
  // A manual reorder replaces the shuffled order as the user's intent.
  return { ...s, items: [...head, ...reordered], unshuffledOrder: s.shuffle ? [...head, ...reordered].map((i) => i.uid) : [] };
}

/** Drop everything after the current item (history and current stay). */
export function clearUpcoming(s: QueueState): QueueState {
  if (upcoming(s).length === 0) return s;
  const kept = s.index < 0 ? [] : s.items.slice(0, s.index + 1);
  const keptIds = new Set(kept.map((i) => i.uid));
  return { ...s, items: kept, unshuffledOrder: s.unshuffledOrder.filter((id) => keptIds.has(id)) };
}

/** Shuffle "up next" (on), or restore its original order (off). */
export function setShuffle(s: QueueState, on: boolean, random: () => number = Math.random, lastHeard?: LastHeard): QueueState {
  if (on === s.shuffle) return s;
  const head = s.index < 0 ? [] : s.items.slice(0, s.index + 1);
  const next = upcoming(s);
  if (on) {
    const playing = current(s);
    const items = [...head, ...shuffleFresh(next, random, lastHeard, playing ? [playing] : [])];
    return { ...s, shuffle: true, items, unshuffledOrder: s.items.map((i) => i.uid) };
  }
  // Original order for items that existed before shuffling; items added since keep their relative order at the end.
  const rank = new Map(s.unshuffledOrder.map((uid, i) => [uid, i]));
  const known = next.filter((i) => rank.has(i.uid)).sort((a, b) => rank.get(a.uid)! - rank.get(b.uid)!);
  const added = next.filter((i) => !rank.has(i.uid));
  return { ...s, shuffle: false, items: [...head, ...known, ...added], unshuffledOrder: [] };
}

export function cycleRepeat(s: QueueState): QueueState {
  const order: RepeatMode[] = ["off", "queue", "track"];
  return { ...s, repeat: order[(order.indexOf(s.repeat) + 1) % order.length] };
}

export type Advance = "play" | "replay" | "stop";

/**
 * What happens after the current item: when it finishes (`auto`) or on Next.
 *  - repeat track: a finished item plays again (Next still moves on)
 *  - end of queue: wraps to the start with repeat on, otherwise stops
 */
export function advance(s: QueueState, auto: boolean): { state: QueueState; action: Advance } {
  if (s.index < 0) return { state: s, action: "stop" };
  if (auto && s.repeat === "track") return { state: s, action: "replay" };
  if (s.index + 1 < s.items.length) return { state: { ...s, index: s.index + 1 }, action: "play" };
  if (s.repeat !== "off") return { state: { ...s, index: 0 }, action: s.items.length > 1 ? "play" : "replay" };
  return { state: s, action: "stop" };
}

/** The song that will play when the current one ends (none if it repeats or the queue stops). */
export function peekNext(s: QueueState): QueueItem | undefined {
  const { state, action } = advance(s, true);
  return action === "play" ? (current(state) ?? undefined) : undefined;
}

/** Step back to the previous item; at the start, wraps with repeat-queue, else stays. */
export function back(s: QueueState): { state: QueueState; moved: boolean } {
  if (s.index > 0) return { state: { ...s, index: s.index - 1 }, moved: true };
  if (s.index === 0 && s.repeat === "queue" && s.items.length > 1) {
    return { state: { ...s, index: s.items.length - 1 }, moved: true };
  }
  return { state: s, moved: false };
}

function insertAt(s: QueueState, item: QueueItem, at: number): QueueState {
  const items = [...s.items];
  items.splice(at, 0, item);
  return {
    ...s,
    items,
    index: s.index >= at && s.index >= 0 ? s.index + 1 : s.index,
    unshuffledOrder: s.shuffle ? [...s.unshuffledOrder, item.uid] : s.unshuffledOrder,
  };
}

/**
 * Shuffle order that gets through every song before repeating any:
 *  1. songs not heard in the last week, in random order;
 *  2. songs heard recently: the older half in random order, then the newer half,
 *     least recently heard first (what you just heard comes last);
 *  3. second copies of a song listed twice (or already playing, `before`), at the very end.
 */
export function shuffleFresh(list: QueueItem[], random: () => number, lastHeard?: LastHeard, before: QueueItem[] = []): QueueItem[] {
  const seen = new Set(before.map((i) => trackId(i.track)));
  const unique: QueueItem[] = [];
  const repeats: QueueItem[] = [];
  for (const item of shuffled(list, random)) {
    const id = trackId(item.track);
    (seen.has(id) ? repeats : unique).push(item);
    seen.add(id);
  }
  const heardAt = new Map(unique.map((i) => [i.uid, lastHeard?.(i.track)]));
  const fresh = unique.filter((i) => heardAt.get(i.uid) === undefined);
  const heard = unique.filter((i) => heardAt.get(i.uid) !== undefined).sort((a, b) => heardAt.get(a.uid)! - heardAt.get(b.uid)!);
  const older = heard.slice(0, Math.floor(heard.length / 2));
  return [...fresh, ...shuffled(older, random), ...heard.slice(older.length), ...repeats];
}

const trackId = (t: SourceTrack) => `${t.source}:${t.sourceId}`;

/** Fisher-Yates with an injectable random source (tests pass a seeded one). */
function shuffled<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
