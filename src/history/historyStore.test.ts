import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "../library/types";
import { createHistoryStore } from "./historyStore";

const entry = (id: number, startedAt: number) => ({ id, startedAt }) as HistoryEntry;
/** 7 entries, newest first, at times 700, 600, ... 100. */
const ALL = [7, 6, 5, 4, 3, 2, 1].map((n) => entry(n, n * 100));

function api(fail = false) {
  const calls: (number | null)[] = [];
  return {
    calls,
    history: async (before: number | null, limit = 100) => {
      calls.push(before);
      if (fail) throw new Error("db locked");
      return ALL.filter((e) => before === null || e.startedAt < before).slice(0, limit);
    },
  };
}

describe("history store", () => {
  it("loads the first page and pages back from the last entry", async () => {
    const a = api();
    const store = createHistoryStore(a, 3);
    await store.load();
    expect(store.getState().entries.map((e) => e.id)).toEqual([7, 6, 5]);
    expect(store.getState().hasMore).toBe(true);
    await store.loadMore();
    await store.loadMore();
    expect(store.getState().entries.map((e) => e.id)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(store.getState().hasMore).toBe(false);
    expect(a.calls).toEqual([null, 500, 200]);
    await store.loadMore(); // nothing more: no call
    expect(a.calls).toHaveLength(3);
  });

  it("errors are reported", async () => {
    const store = createHistoryStore(api(true), 3);
    await store.load();
    expect(store.getState()).toMatchObject({ status: "error", error: "db locked" });
  });

  it("invalidate reloads only after the history was shown", async () => {
    const a = api();
    const store = createHistoryStore(a, 3);
    store.invalidate();
    expect(a.calls).toEqual([]);
    await store.load();
    store.invalidate();
    expect(a.calls).toEqual([null, null]);
  });
});
