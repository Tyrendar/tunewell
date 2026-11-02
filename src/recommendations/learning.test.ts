import { describe, expect, it } from "vitest";
import { BASE_MIX, createLearning, learn, learnedWeight, LEARNING, type OutcomeRecord } from "./learning";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const outcome = (o: Partial<OutcomeRecord> & Pick<OutcomeRecord, "origin" | "outcome">): OutcomeRecord => ({
  at: NOW - DAY, key: `t:${Math.random()}`, tags: [], isNew: false, ...o,
});
const many = (n: number, o: Partial<OutcomeRecord> & Pick<OutcomeRecord, "origin" | "outcome">) => Array.from({ length: n }, () => outcome(o));

describe("learning from recommendations", () => {
  it("kinds you take to move up, kinds you skip move down, within bounds", () => {
    const learned = learn([...many(10, { origin: "radio", outcome: "played" }), ...many(10, { origin: "explore", outcome: "quick_skip" })], NOW);
    expect(learned.bySource.radio!.weight).toBeGreaterThan(1.2);
    expect(learned.bySource.explore!.weight).toBeLessThan(0.8);
    expect(learned.bySource.radio!.weight).toBeLessThanOrEqual(LEARNING.max);
    expect(learned.bySource.explore!.weight).toBeGreaterThanOrEqual(LEARNING.min);
  });

  it("a couple of outcomes don't swing anything; old ones fade", () => {
    const few = learn(many(1, { origin: "similar", outcome: "quick_skip" }), NOW);
    expect(few.bySource.similar!.weight).toBeGreaterThan(0.7);
    const old = learn([...many(10, { origin: "similar", outcome: "quick_skip", at: NOW - 400 * DAY }), ...many(10, { origin: "radio", outcome: "played" })], NOW);
    expect(old.bySource.similar!.seen).toBeLessThan(0.1);
  });

  it("genres of new music: learned only from new music, and only once there's enough", () => {
    const learned = learn(
      [
        ...many(6, { origin: "explore", outcome: "played", isNew: true, tags: ["persian rap"] }),
        ...many(6, { origin: "explore", outcome: "quick_skip", isNew: true, tags: ["edm"] }),
        ...many(6, { origin: "familiar", outcome: "quick_skip", isNew: false, tags: ["persian rap"] }), // your own artists: not about genres
        ...many(1, { origin: "explore", outcome: "played", isNew: true, tags: ["jazz"] }),
      ],
      NOW,
    );
    expect(learned.byTag["persian rap"].weight).toBeGreaterThan(1);
    expect(learned.byTag["edm"].weight).toBeLessThan(1);
    expect(learned.byTag["jazz"]).toBeUndefined();
    const persian = learnedWeight(learned, "explore", ["persian rap"], true);
    const edm = learnedWeight(learned, "explore", ["edm"], true);
    expect(persian).toBeGreaterThan(edm);
    expect(learnedWeight(learned, "explore", ["edm"], false)).toBe(learned.bySource.explore!.weight); // not new: tags don't count
  });

  it("how much is new follows how you take to new music", () => {
    const keen = learn([...many(15, { origin: "explore", outcome: "saved", isNew: true }), ...many(15, { origin: "familiar", outcome: "skip" })], NOW);
    const wary = learn([...many(15, { origin: "explore", outcome: "quick_skip", isNew: true }), ...many(15, { origin: "familiar", outcome: "played" })], NOW);
    const newOf = (l: typeof keen) => l.mix.adjacent + l.mix.explore;
    expect(newOf(keen)).toBeGreaterThan(BASE_MIX.adjacent + BASE_MIX.explore);
    expect(newOf(wary)).toBeLessThan(BASE_MIX.adjacent + BASE_MIX.explore);
    for (const l of [keen, wary]) expect(l.mix.familiar + newOf(l)).toBe(BASE_MIX.familiar + BASE_MIX.adjacent + BASE_MIX.explore);
  });

  it("nothing learned yet: everything stays as it was", () => {
    const learned = learn([], NOW);
    expect(learned.mix).toEqual(BASE_MIX);
    expect(learnedWeight(learned, "radio", ["x"], true)).toBe(1);
  });
});

describe("recording outcomes", () => {
  function setup(saved: unknown = []) {
    const writes: OutcomeRecord[][] = [];
    let clock = NOW;
    const l = createLearning({ load: async () => saved, save: async (r) => void writes.push(r), now: () => clock });
    return { l, writes, advance: (ms: number) => (clock += ms) };
  }
  const from = { key: "t:a", origin: "similar" as const, tags: ["trip hop"], isNew: true };

  it("a recommended song played, or skipped (quickly or later), is recorded once", async () => {
    const { l, writes } = setup();
    await l.load();
    l.started(1, from);
    l.played(1);
    l.played(1); // only once
    l.started(2, { ...from, key: "t:b" });
    l.skipped(2, 3_000);
    l.started(3, { ...from, key: "t:c" });
    l.skipped(3, 25_000);
    expect(l.records().map((r) => [r.key, r.outcome])).toEqual([["t:a", "played"], ["t:b", "quick_skip"], ["t:c", "skip"]]);
    expect(writes).toHaveLength(3);
  });

  it("songs that weren't recommended teach nothing", async () => {
    const { l } = setup();
    await l.load();
    l.started(1, null);
    l.played(1);
    l.skipped(1, 1000);
    expect(l.records()).toEqual([]);
  });

  it("saved soon after it was recommended: the best outcome; much later: not counted", async () => {
    const { l, advance } = setup();
    await l.load();
    l.started(1, from);
    l.played(1);
    l.saved("t:a");
    expect(l.records().at(-1)?.outcome).toBe("saved");
    l.started(2, { ...from, key: "t:old" });
    l.played(2);
    advance(5 * DAY);
    l.saved("t:old");
    expect(l.records().filter((r) => r.key === "t:old").map((r) => r.outcome)).toEqual(["played"]);
  });

  it("reads back what was saved, leaving out anything malformed", async () => {
    const good: OutcomeRecord = { at: 1, key: "t:a", origin: "radio", tags: [], isNew: false, outcome: "played" };
    const { l } = setup([good, { at: "x" }, null, { ...good, outcome: "loved" }]);
    await l.load();
    expect(l.records()).toEqual([good]);
  });
});
