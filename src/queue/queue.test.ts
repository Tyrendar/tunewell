import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources";
import {
  shuffleFresh,
  EMPTY_QUEUE,
  addAllToQueue,
  addToQueue,
  advance,
  back,
  clearQueued,
  clearUpcoming,
  current,
  cycleRepeat,
  history,
  jumpTo,
  moveUpcoming,
  playNext,
  playList,
  playNow,
  queuedNext,
  remove,
  setShuffle,
  upcoming,
  type QueueItem,
  type QueueState,
} from "./queue";

const item = (id: string, uid = id): QueueItem => ({
  uid,
  track: { source: "t", sourceId: id, title: id, artist: null, album: null, durationMs: 1, artworkUrl: null, sourceUrl: null } as SourceTrack,
});

/** Builds a queue [a, b, c, ...] with the cursor at `index`. */
function queue(ids: string[], index = 0, extra: Partial<QueueState> = {}): QueueState {
  return { ...EMPTY_QUEUE, items: ids.map((id) => item(id)), index, ...extra };
}

const ids = (items: QueueItem[]) => items.map((i) => i.uid);
const view = (s: QueueState) => ({ history: ids(history(s)), current: current(s)?.uid ?? null, upcoming: ids(upcoming(s)) });

/** Deterministic random source. */
function seeded(seed = 7) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
}

describe("adding", () => {
  it("add to an empty queue makes it current", () => {
    expect(view(addToQueue(EMPTY_QUEUE, item("a")))).toEqual({ history: [], current: "a", upcoming: [] });
  });

  it("added songs wait right after the current one, ahead of the list: add at their end, play next at their front", () => {
    let s = queue(["a", "b", "c"]);
    s = addToQueue(s, item("d"));
    expect(view(s).upcoming).toEqual(["d", "b", "c"]);
    s = addToQueue(s, item("e"));
    expect(view(s).upcoming).toEqual(["d", "e", "b", "c"]);
    s = playNext(s, item("f"));
    expect(view(s)).toEqual({ history: [], current: "a", upcoming: ["f", "d", "e", "b", "c"] });
    expect(ids(queuedNext(s))).toEqual(["f", "d", "e"]);
  });

  it("once the added songs play, the next ones you add follow them; the list goes on after", () => {
    let s = addToQueue(addToQueue(queue(["a", "b", "c"]), item("d")), item("e"));
    s = advance(s, true).state; // d plays
    s = addToQueue(s, item("g"));
    expect(view(s)).toEqual({ history: ["a"], current: "d", upcoming: ["e", "g", "b", "c"] });
    s = advance(advance(s, true).state, true).state; // e, then g
    s = addToQueue(s, item("h"));
    expect(view(s)).toEqual({ history: ["a", "d", "e"], current: "g", upcoming: ["h", "b", "c"] });
  });

  it("Clear added removes only the songs you added; the list goes on", () => {
    let s = playNext(addToQueue(addToQueue(queue(["a", "b", "c"]), item("d")), item("e")), item("f"));
    s = clearQueued(s);
    expect(view(s)).toEqual({ history: [], current: "a", upcoming: ["b", "c"] });
    expect(clearQueued(s)).toBe(s);
    s = addToQueue(s, item("g"));
    expect(view(s).upcoming, "adding again starts a new block").toEqual(["g", "b", "c"]);
  });

  it("adding several (e.g. a whole album) keeps their order", () => {
    const s = addAllToQueue(addToQueue(queue(["a", "b"]), item("d")), [item("x"), item("y")]);
    expect(view(s).upcoming).toEqual(["d", "x", "y", "b"]);
  });

  it("play now: becomes current, previous current moves to history, upcoming is kept", () => {
    const s = playNow(queue(["a", "b", "c"]), item("x"));
    expect(view(s)).toEqual({ history: ["a"], current: "x", upcoming: ["b", "c"] });
  });

  it("the same song can be queued twice", () => {
    const s = addToQueue(addToQueue(EMPTY_QUEUE, item("a", "1")), item("a", "2"));
    expect(ids(s.items)).toEqual(["1", "2"]);
  });
});

describe("playing a list", () => {
  const list = (...xs: string[]) => xs.map((x) => item(x));

  it("replaces up next; the current item moves to history", () => {
    const s = playList(queue(["a", "b", "c"]), list("x", "y", "z"));
    expect(view(s)).toEqual({ history: ["a"], current: "x", upcoming: ["y", "z"] });
  });

  it("can start part-way through", () => {
    expect(view(playList(EMPTY_QUEUE, list("x", "y", "z"), 1))).toEqual({ history: [], current: "y", upcoming: ["z"] });
  });

  it("with shuffle on: the start item first, the rest shuffled; shuffle off restores list order", () => {
    const shuffledQueue = { ...queue(["a"]), shuffle: true };
    const s = playList(shuffledQueue, list("p", "q", "r", "s", "t", "u", "v"), 2, seeded());
    expect(view(s).current).toBe("r");
    expect([...view(s).upcoming].sort()).toEqual(["p", "q", "s", "t", "u", "v"]);
    expect(view(s).upcoming).not.toEqual(["p", "q", "s", "t", "u", "v"]);
    expect(view(setShuffle(s, false)).upcoming).toEqual(["p", "q", "s", "t", "u", "v"]);
  });

  it("an empty list changes nothing", () => {
    const s = queue(["a"]);
    expect(playList(s, [])).toBe(s);
  });

  it("add all appends in order and starts an idle queue", () => {
    expect(view(addAllToQueue(EMPTY_QUEUE, list("x", "y")))).toEqual({ history: [], current: "x", upcoming: ["y"] });
    expect(view(addAllToQueue(queue(["a"]), list("x", "y"))).upcoming).toEqual(["x", "y"]);
  });
});

describe("editing", () => {
  it("jump to an upcoming item; skipped ones count as played", () => {
    expect(view(jumpTo(queue(["a", "b", "c", "d"]), "c"))).toEqual({ history: ["a", "b"], current: "c", upcoming: ["d"] });
    expect(jumpTo(queue(["a"]), "missing")).toEqual(queue(["a"]));
  });

  it("remove keeps the cursor on the current item", () => {
    const s = queue(["a", "b", "c", "d"], 2);
    expect(view(remove(s, "a"))).toEqual({ history: ["b"], current: "c", upcoming: ["d"] });
    expect(view(remove(s, "d"))).toEqual({ history: ["a", "b"], current: "c", upcoming: [] });
    expect(remove(s, "c")).toBe(s); // current can't be removed
  });

  it("move within up next, clamped", () => {
    const s = queue(["a", "b", "c", "d"]);
    expect(view(moveUpcoming(s, "d", 0)).upcoming).toEqual(["d", "b", "c"]);
    expect(view(moveUpcoming(s, "b", 99)).upcoming).toEqual(["c", "d", "b"]);
    expect(moveUpcoming(s, "a", 0)).toBe(s); // current is not in "up next"
  });

  it("clear drops up next but keeps history and current", () => {
    expect(view(clearUpcoming(queue(["a", "b", "c"], 1)))).toEqual({ history: ["a"], current: "b", upcoming: [] });
  });
});

describe("shuffle", () => {
  it("shuffles only up next, keeping history and current in place", () => {
    const s = setShuffle(queue(["a", "b", "c", "d", "e", "f", "g"], 2), true, seeded());
    expect(view(s).history).toEqual(["a", "b"]);
    expect(view(s).current).toBe("c");
    expect([...view(s).upcoming].sort()).toEqual(["d", "e", "f", "g"]);
    expect(view(s).upcoming).not.toEqual(["d", "e", "f", "g"]);
  });

  it("turning shuffle off restores the original order", () => {
    const original = queue(["a", "b", "c", "d", "e", "f"]);
    const s = setShuffle(setShuffle(original, true, seeded()), false);
    expect(ids(s.items)).toEqual(ids(original.items));
  });

  it("songs you added stay first, in your order, when shuffle is turned on or off", () => {
    let s = addToQueue(addToQueue(queue(["a", "b", "c", "d"]), item("y")), item("z"));
    s = setShuffle(s, true, seeded());
    expect(view(s).upcoming.slice(0, 2)).toEqual(["y", "z"]);
    expect([...view(s).upcoming.slice(2)].sort()).toEqual(["b", "c", "d"]);
    s = addToQueue(s, item("w"));
    s = setShuffle(s, false);
    expect(view(s).upcoming).toEqual(["y", "z", "w", "b", "c", "d"]);
  });

  it("restores order correctly after advancing while shuffled", () => {
    let s = setShuffle(queue(["a", "b", "c", "d", "e"]), true, seeded());
    s = advance(s, true).state; // now on the first shuffled item
    const now = view(s).current;
    s = setShuffle(s, false);
    expect(view(s).current).toBe(now);
    // The rest returns to original relative order.
    const rest = ["b", "c", "d", "e"].filter((x) => x !== now && !view(s).history.includes(x));
    expect(view(s).upcoming).toEqual(rest);
  });

  it("removing while shuffled doesn't resurrect the item later", () => {
    let s = setShuffle(queue(["a", "b", "c"]), true, seeded());
    s = remove(s, "b");
    s = setShuffle(s, false);
    expect(ids(s.items)).toEqual(["a", "c"]);
  });
});

describe("advancing", () => {
  it("moves to the next item, then stops at the end with repeat off", () => {
    let r = advance(queue(["a", "b"]), true);
    expect([r.action, current(r.state)?.uid]).toEqual(["play", "b"]);
    r = advance(r.state, true);
    expect([r.action, current(r.state)?.uid]).toEqual(["stop", "b"]);
  });

  it("repeat track replays when a song ends, but Next still moves on", () => {
    const s = queue(["a", "b"], 0, { repeat: "track" });
    expect(advance(s, true).action).toBe("replay");
    expect(current(advance(s, false).state)?.uid).toBe("b");
  });

  it("repeat queue wraps to the start", () => {
    const r = advance(queue(["a", "b"], 1, { repeat: "queue" }), true);
    expect([r.action, current(r.state)?.uid]).toEqual(["play", "a"]);
  });

  it("repeat queue with one song replays it", () => {
    expect(advance(queue(["a"], 0, { repeat: "queue" }), true).action).toBe("replay");
  });

  it("an empty queue never plays", () => {
    expect(advance(EMPTY_QUEUE, true).action).toBe("stop");
  });

  it("back walks through history; at the start it wraps only with repeat queue", () => {
    expect(current(back(queue(["a", "b"], 1)).state)?.uid).toBe("a");
    expect(back(queue(["a", "b"], 0)).moved).toBe(false);
    expect(current(back(queue(["a", "b"], 0, { repeat: "queue" })).state)?.uid).toBe("b");
  });

  it("repeat cycles off -> queue -> track -> off", () => {
    let s = queue(["a"]);
    const seen = [];
    for (let i = 0; i < 4; i++) {
      s = cycleRepeat(s);
      seen.push(s.repeat);
    }
    expect(seen).toEqual(["queue", "track", "off", "queue"]);
  });
});

describe("shuffleFresh", () => {
  const items = (...ids: string[]) => ids.map((id, i) => ({ uid: `u${i}`, track: { source: "youtube", sourceId: id, title: id } as SourceTrack }));
  const ids = (l: { track: SourceTrack }[]) => l.map((i) => i.track.sourceId);

  it("every song once before any repeat: a song listed twice comes again only at the end", () => {
    for (let run = 0; run < 50; run++) {
      const order = ids(shuffleFresh(items("a", "b", "a", "c", "d"), Math.random));
      expect(new Set(order.slice(0, 4)).size).toBe(4);
      expect(order[4]).toBe("a");
    }
  });

  it("what's playing counts as heard: its other copies go to the end", () => {
    const list = items("a", "b", "c");
    expect(ids(shuffleFresh(list, Math.random, undefined, [list[0]])).at(-1)).toBe("a");
  });

  it("songs heard in the last week come after the rest, the most recent last", () => {
    const heard: Record<string, number> = { a: 4, b: 3, c: 2, d: 1 };
    for (let run = 0; run < 50; run++) {
      const order = ids(shuffleFresh(items("a", "b", "c", "d", "x", "y"), Math.random, (t) => heard[t.sourceId]));
      expect(order.slice(0, 2).sort()).toEqual(["x", "y"]);
      expect(order.slice(2, 4).sort()).toEqual(["c", "d"]); // the older half, shuffled
      expect(order.slice(4)).toEqual(["b", "a"]);
    }
  });
});
