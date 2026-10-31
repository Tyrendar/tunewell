import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../../sources";
import type { QueueItem } from "../queue";
import { classicOrder, fisherYates, newSeed, seededRandom, shufflerFor } from "./engine";

const item = (id: string, uid = id): QueueItem => ({
  uid,
  track: { source: "t", sourceId: id, title: id, artist: null, album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null } as SourceTrack,
});
const items = (...ids: string[]) => ids.map((id, i) => item(id, `u${i}`));
const ids = (list: QueueItem[]) => list.map((i) => i.track.sourceId);

describe("seeded random", () => {
  it("the same seed gives the same numbers, a different one others", () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect(seededRandom(43)()).not.toBe(first[0]);
    expect(first.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it("new seeds are 32-bit integers", () => {
    expect(Number.isInteger(newSeed())).toBe(true);
    expect(newSeed(() => 0.999999999)).toBeLessThan(2 ** 32);
  });
});

describe("Classic shuffle", () => {
  it("has every song exactly once in a round", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const list = items(...Array.from({ length: 30 }, (_, i) => `s${i}`));
      const order = classicOrder(list, [], seededRandom(seed));
      expect(order).toHaveLength(30);
      expect(new Set(ids(order)).size).toBe(30);
    }
  });

  it("is fair: over many runs every song is equally likely at every position", () => {
    const n = 5;
    const runs = 20_000;
    const counts = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const random = seededRandom(7);
    const list = items("a", "b", "c", "d", "e");
    for (let r = 0; r < runs; r++) {
      classicOrder(list, [], random).forEach((it, pos) => counts["abcde".indexOf(it.track.sourceId)][pos]++);
    }
    const expected = runs / n;
    // Each count within 5% of 1/n (about six standard deviations at this many runs).
    for (const row of counts) for (const c of row) expect(Math.abs(c - expected) / expected).toBeLessThan(0.05);
  });

  it("plays a song listed twice (or already playing) a second time only after all the others", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const order = ids(classicOrder(items("a", "b", "a", "c", "d"), [], seededRandom(seed)));
      expect(order.slice(0, 4).sort()).toEqual(["a", "b", "c", "d"]);
      expect(order[4]).toBe("a");
      const after = ids(classicOrder(items("a", "b", "c"), [item("a", "playing")], seededRandom(seed)));
      expect(after[2]).toBe("a");
    }
  });

  it("handles empty, single and two-song lists", () => {
    expect(classicOrder([], [], seededRandom(1))).toEqual([]);
    expect(ids(classicOrder(items("a"), [], seededRandom(1)))).toEqual(["a"]);
    expect(ids(classicOrder(items("a", "b"), [], seededRandom(1))).sort()).toEqual(["a", "b"]);
  });

  it("a mode's shuffler is reproducible from its seed and round, and each round differs", () => {
    const list = items(...Array.from({ length: 20 }, (_, i) => `s${i}`));
    const round0 = ids(shufflerFor({ mode: "classic", seed: 99, cycle: 0 })(list, []));
    expect(ids(shufflerFor({ mode: "classic", seed: 99, cycle: 0 })(list, []))).toEqual(round0);
    expect(ids(shufflerFor({ mode: "classic", seed: 99, cycle: 1 })(list, []))).not.toEqual(round0);
  });

  it("Fisher–Yates leaves the input alone", () => {
    const input = [1, 2, 3, 4];
    fisherYates(input, seededRandom(3));
    expect(input).toEqual([1, 2, 3, 4]);
  });
});
