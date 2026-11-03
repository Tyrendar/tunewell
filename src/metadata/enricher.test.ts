import { describe, expect, it } from "vitest";
import { BATCH, createEnricher, RATE_LIMIT_PAUSE_MS, STALE_MS, type ArtistAnswer, type EnricherDeps, type Status } from "./enricher";

const answer = (over: Partial<ArtistAnswer> = {}): ArtistAnswer => ({
  name: "x", mbid: null, country: null, tags: [{ name: "Persian Hip-Hop", count: 100, source: "lastfm" }],
  similar: [{ name: "Yas", match: 0.9 }], sources: { musicbrainz: "ok", lastfm: "ok" }, ...over,
});

function setup(opts: { artists?: string[]; statuses?: Status[]; answers?: Record<string, ArtistAnswer | Error>; settings?: Partial<ReturnType<EnricherDeps["settings"]>> } = {}) {
  let clock = 1_800_000_000_000;
  const calls = { lookups: [] as [string, string | null][], saved: [] as unknown[], failed: [] as [string, number][], rejected: 0 };
  const statuses = new Map((opts.statuses ?? []).map((s) => [s.key, s]));
  const timers: (() => void)[] = [];
  const deps: EnricherDeps = {
    wanted: async () => ({ artists: (opts.artists ?? ["hichkas"]).map((k) => ({ key: k, name: k })), tracks: [] }),
    status: async (_kind, keys) => keys.flatMap((k) => (statuses.has(k) ? [statuses.get(k)!] : [])),
    lookupArtist: async (name, key) => {
      calls.lookups.push([name, key]);
      const a = opts.answers?.[name] ?? answer();
      if (a instanceof Error) throw a;
      return a;
    },
    lookupTrack: async () => ({ mbid: null, releaseYear: 1999, album: null, tags: [], sources: { musicbrainz: "ok", lastfm: "skipped" } }),
    saveArtist: async (found) => {
      calls.saved.push(found);
    },
    saveTrack: async () => {},
    failed: async (_kind, key, _name, retryAt) => {
      calls.failed.push([key, retryAt]);
    },
    settings: () => ({ enabled: true, lastfmKey: "k".repeat(32), lastfmKeyRejected: false, ...opts.settings }),
    keyRejected: () => calls.rejected++,
    saved: () => {},
    now: () => clock,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  };
  return { e: createEnricher(deps), calls, timers, advance: (ms: number) => (clock += ms), now: () => clock };
}

describe("music info lookups", () => {
  it("looks an artist up and saves its interpreted tags and similar artists", async () => {
    const { e, calls } = setup();
    await e.run();
    expect(calls.lookups).toEqual([["hichkas", "k".repeat(32)]]);
    expect(calls.saved[0]).toMatchObject({
      key: "hichkas",
      similar: [{ key: "yas", name: "Yas", match: 0.9 }],
      tags: expect.arrayContaining([expect.objectContaining({ tag: "persian rap", kind: "genre" }), expect.objectContaining({ tag: "persian", kind: "scene" })]),
    });
  });

  it("only what was never looked up, or not for a month, and not before a failure's wait is over", async () => {
    const day = 24 * 60 * 60 * 1000;
    const { e, calls, now } = setup({
      artists: ["fresh", "stale", "waiting", "new"],
      statuses: [
        { key: "fresh", fetchedAt: 1_800_000_000_000 - day, retryAt: null, failures: 0 },
        { key: "stale", fetchedAt: 1_800_000_000_000 - STALE_MS - day, retryAt: null, failures: 0 },
        { key: "waiting", fetchedAt: null, retryAt: 1_800_000_000_000 + day, failures: 2 },
      ],
    });
    void now;
    await e.run();
    expect(calls.lookups.map(([n]) => n)).toEqual(["stale", "new"]);
  });

  it("a few at a time; the next batch follows soon", async () => {
    const many = Array.from({ length: BATCH + 5 }, (_, i) => `a${i}`);
    const { e, calls, timers } = setup({ artists: many });
    await e.run();
    expect(calls.lookups).toHaveLength(BATCH);
    expect(timers).toHaveLength(1);
  });

  it("a rate limit pauses everything a while; a failure waits and is tried again later", async () => {
    const { e, calls, now } = setup({ artists: ["a", "b"], answers: { a: answer({ sources: { musicbrainz: "rate_limited", lastfm: "ok" } }) } });
    await e.run();
    expect(calls.lookups).toHaveLength(1);
    expect(calls.failed).toEqual([["a", now() + RATE_LIMIT_PAUSE_MS]]);
    expect(calls.saved).toEqual([]); // half an answer isn't saved
    await e.run();
    expect(calls.lookups).toHaveLength(1); // paused

    const offline = setup({ artists: ["a", "b"], answers: { a: new Error("offline") } });
    await offline.e.run();
    expect(offline.calls.failed[0][0]).toBe("a");
    expect(offline.calls.failed[0][1]).toBeGreaterThan(offline.now());
    expect(offline.calls.lookups).toHaveLength(1); // the run ends: the rest would fail too
  });

  it("a key Last.fm turns down is reported and not sent again; MusicBrainz carries on", async () => {
    const { e, calls } = setup({ answers: { hichkas: answer({ sources: { musicbrainz: "ok", lastfm: "bad_key" } }) } });
    await e.run();
    expect(calls.rejected).toBe(1);
    expect(calls.saved).toHaveLength(1);
    const after = setup({ settings: { lastfmKeyRejected: true } });
    await after.e.run();
    expect(after.calls.lookups[0][1]).toBeNull();
  });

  it("an artist whose page was opened is looked up next, ahead of the batch", async () => {
    const { e, calls } = setup({ artists: ["a", "b", "c"] });
    const run = e.run();
    e.lookUpSoon({ key: "opened", name: "opened" });
    await run;
    expect(calls.lookups.map(([n]) => n)).toEqual(["opened", "a", "b", "c"]);
  });

  it("switched off: nothing is looked up", async () => {
    const { e, calls } = setup({ settings: { enabled: false } });
    await e.run();
    expect(calls.lookups).toEqual([]);
  });
});

describe("looked up before crowd data", () => {
  it("is looked up again once, for ListenBrainz's similar artists", async () => {
    const before = Date.UTC(2026, 9, 30);
    const deps = setup({ artists: ["old"], statuses: [{ key: "old", fetchedAt: before, retryAt: null, failures: 0 }] });
    await deps.e.run();
    expect(deps.calls.lookups.map(([n]) => n)).toEqual(["old"]);
  });
});
