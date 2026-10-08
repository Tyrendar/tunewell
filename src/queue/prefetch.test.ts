import { describe, expect, it } from "vitest";
import type { PlayerState } from "../player/types";
import type { SourceTrack } from "../sources";
import { connectPrefetch } from "./prefetch";
import { EMPTY_QUEUE, peekNext, type QueueState } from "./queue";

const song = (id: string) => ({ source: "youtube", sourceId: id, title: id }) as SourceTrack;
const queueOf = (ids: string[], index: number, repeat: QueueState["repeat"] = "off"): QueueState => ({
  ...EMPTY_QUEUE,
  items: ids.map((id) => ({ uid: `u-${id}`, track: song(id) })),
  index,
  repeat,
});

function setup(q: QueueState) {
  let p: PlayerState = {
    track: q.items[q.index]?.track ?? null, status: "playing", positionSec: 0, durationSec: 200, volume: 1, muted: false,
    error: null, buffering: false, bufferedSec: 10, playId: 1,
  };
  let qs = q;
  const pl: (() => void)[] = [];
  const ql: (() => void)[] = [];
  const fetched: string[] = [];
  connectPrefetch(
    { getState: () => p, subscribe: (l) => (pl.push(l), () => {}) },
    { getState: () => qs, subscribe: (l) => (ql.push(l), () => {}) },
    (t) => fetched.push(t.sourceId),
  );
  return {
    fetched,
    player: (patch: Partial<PlayerState>) => {
      p = { ...p, ...patch };
      pl.forEach((l) => l());
    },
    queue: (next: QueueState) => {
      qs = next;
      ql.forEach((l) => l());
    },
  };
}

describe("peekNext", () => {
  it("is what will play when the current song ends", () => {
    expect(peekNext(queueOf(["a", "b"], 0))?.track.sourceId).toBe("b");
    expect(peekNext(queueOf(["a", "b"], 1))).toBeUndefined();
    expect(peekNext(queueOf(["a", "b"], 1, "queue"))?.track.sourceId).toBe("a");
    expect(peekNext(queueOf(["a", "b"], 0, "track"))).toBeUndefined();
  });
});

describe("prefetch", () => {
  it("asks for the next song once the current one is playing, once", () => {
    const r = setup(queueOf(["a", "b", "c"], 0));
    r.player({ positionSec: 1 });
    r.player({ positionSec: 2 });
    expect(r.fetched).toEqual(["b"]);
  });

  it("not while the current song is still loading", () => {
    const r = setup(queueOf(["a", "b"], 0));
    r.player({ status: "loading" });
    expect(r.fetched).toEqual([]);
  });

  it("not while the player and the queue disagree (the moment after the queue moves on)", () => {
    const r = setup(queueOf(["a", "b", "c"], 0));
    expect(r.fetched).toEqual([]);
    r.player({ positionSec: 1 });
    expect(r.fetched).toEqual(["b"]);
    // The queue has moved to b, but the player still reports a (ending): must not fetch c yet.
    r.queue(queueOf(["a", "b", "c"], 1));
    expect(r.fetched).toEqual(["b"]);
    // Now b is really playing: c is next.
    r.player({ track: song("b"), playId: 2, positionSec: 0 });
    expect(r.fetched).toEqual(["b", "c"]);
  });

  it("follows queue changes: a new next song is asked for too", () => {
    const r = setup(queueOf(["a", "b"], 0));
    r.player({ positionSec: 1 });
    r.queue(queueOf(["a", "x", "b"], 0)); // "play next" inserted x
    expect(r.fetched).toEqual(["b", "x"]);
  });

  it("nothing to fetch at the end of the queue or with repeat-one", () => {
    const end = setup(queueOf(["a"], 0));
    end.player({ positionSec: 1 });
    const one = setup(queueOf(["a", "b"], 0, "track"));
    one.player({ positionSec: 1 });
    expect([end.fetched, one.fetched]).toEqual([[], []]);
  });

  it("playing the same song again later asks again (it may have been evicted)", () => {
    const r = setup(queueOf(["a", "b"], 0));
    r.player({ positionSec: 1 });
    r.player({ playId: 5, positionSec: 0 });
    expect(r.fetched).toEqual(["b", "b"]);
  });
});
