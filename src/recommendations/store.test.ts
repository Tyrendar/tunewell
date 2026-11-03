import { describe, expect, it } from "vitest";
import type { Recommendations } from "./engine";
import { momentOf } from "./context";
import { createRecommendationsStore, REFRESH_AFTER_MS, type RecommendationsDeps } from "./store";

const empty = { newReleases: [], trending: [], topSongs: [] };
const saved = (generatedAt: number, version = 2) => ({
  version, generatedAt, recommended: [], becauseYouListen: null, moreLikeThis: null, discover: [], rediscover: [],
  newReleases: { fromYourArtists: [], albums: [], singles: [], trending: [] }, shown: { "youtube:x": [1] },
}) as Recommendations;

function deps(stored: unknown, now: number, fail = false) {
  const calls: string[] = [];
  const d: RecommendationsDeps = {
    loadSaved: async () => stored,
    save: async () => void calls.push("save"),
    signals: async () => {
      calls.push("signals");
      if (fail) throw new Error("database is locked");
      return [];
    },
    source: { artist: async () => Promise.reject(new Error("x")), similar: async () => [], discover: async () => empty },
    now: () => now,
  };
  return { d, calls };
}

describe("recommendations store", () => {
  it("shows the saved set at once and doesn't rebuild it while it's fresh", async () => {
    const { d, calls } = deps(saved(1000), 2000);
    const store = createRecommendationsStore(d);
    await store.load();
    expect(store.getState().recs?.generatedAt).toBe(1000);
    expect(calls).toEqual([]);
  });

  it("an old or missing set is rebuilt in the background and saved", async () => {
    const old = deps(saved(0), REFRESH_AFTER_MS + 1);
    const store = createRecommendationsStore(old.d);
    await store.load();
    expect(old.calls).toEqual(["signals", "save"]);
    expect(store.getState().recs?.generatedAt).toBe(REFRESH_AFTER_MS + 1);
    const none = deps(null, 5);
    await createRecommendationsStore(none.d).load();
    expect(none.calls).toEqual(["signals", "save"]);
  });

  it("a fresh set made the old way is shown, then made again", async () => {
    const before = deps(saved(1000, 1), 2000);
    const store = createRecommendationsStore(before.d);
    await store.load();
    expect(before.calls).toEqual(["signals", "save"]);
    expect(store.getState().recs?.version).toBe(2);
  });

  it("what was shown before carries into the next set (so songs aren't endlessly repeated)", async () => {
    const { d } = deps(saved(0), REFRESH_AFTER_MS + 1);
    const store = createRecommendationsStore(d);
    await store.load();
    expect(store.getState().recs?.shown["youtube:x"]).toEqual([1]);
  });

  it("if rebuilding fails, the previous set stays, with the reason", async () => {
    const { d } = deps(saved(0), REFRESH_AFTER_MS + 1, true);
    const store = createRecommendationsStore(d);
    await store.load();
    expect(store.getState()).toMatchObject({ recs: { generatedAt: 0 }, error: "database is locked", updating: false });
  });

  it("saved data that doesn't look right is ignored and rebuilt", async () => {
    const { d, calls } = deps({ generatedAt: "yesterday" }, 5);
    await createRecommendationsStore(d).load();
    expect(calls).toContain("signals");
  });

  describe("time of day (Android)", () => {
    const morning = new Date(2026, 9, 1, 9).getTime(); // a Thursday
    const evening = new Date(2026, 9, 1, 19).getTime();
    const withContext = (stored: unknown, clock: { now: number }) => {
      const { d, calls } = deps(stored, 0);
      d.now = () => clock.now;
      d.context = async (at) => ({ moment: momentOf(at), lift: () => 0 });
      return { d, calls };
    };

    it("a fresh set made for another part of the day is made again; one for this part isn't", async () => {
      const clock = { now: evening };
      const other = withContext({ ...saved(evening - 60_000), moment: momentOf(morning) }, clock);
      const store = createRecommendationsStore(other.d);
      await store.load();
      expect(other.calls).toEqual(["signals", "save"]);
      expect(store.getState().recs?.moment).toEqual(momentOf(evening));
      const same = withContext({ ...saved(evening - 60_000), moment: momentOf(evening) }, clock);
      await createRecommendationsStore(same.d).load();
      expect(same.calls).toEqual([]);
    });

    it("back in the app later in the day: made again; at the same part of the day: not", async () => {
      const clock = { now: morning };
      const { d, calls } = withContext(null, clock);
      const store = createRecommendationsStore(d);
      await store.load();
      calls.length = 0;
      clock.now = morning + 60 * 60_000;
      await store.resumed();
      expect(calls).toEqual([]);
      clock.now = evening;
      await store.resumed();
      expect(calls).toEqual(["signals", "save"]);
    });

    it("without it (the desktop app), the part of the day changes nothing", async () => {
      const { d, calls } = deps({ ...saved(evening - 60_000) }, evening);
      const store = createRecommendationsStore(d);
      await store.load();
      await store.resumed();
      expect(calls).toEqual([]);
    });
  });
});
