import { describe, expect, it } from "vitest";
import type { LibraryApi } from "./libraryApi";
import { createLibraryStore } from "./libraryStore";
import type { LibraryTrack } from "./types";

const t = (id: number) => ({ id, title: `t${id}` }) as LibraryTrack;

function controllableApi() {
  const lists: { view: string; resolve: (v: LibraryTrack[]) => void; reject: (e: unknown) => void }[] = [];
  let removeError: Error | null = null;
  const removed: number[] = [];
  const api: LibraryApi = {
    trackStarted: async () => t(0),
    playCounted: async () => ({ track: t(0), historyId: 1 }),
    historyUpdate: async () => {},
    recordSkip: async () => {},
    history: async () => [],
    list: (view) => new Promise((resolve, reject) => lists.push({ view, resolve, reject })),
    remove: async (id) => {
      removed.push(id);
      if (removeError) throw removeError;
    },
  };
  return { api, lists, removed, failRemove: (e: Error) => (removeError = e) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("library store", () => {
  it("loads a view, keeping old tracks visible while refreshing", async () => {
    const { api, lists } = controllableApi();
    const store = createLibraryStore(api);
    void store.load("most_played");
    expect(store.getState().most_played.status).toBe("loading");
    lists[0].resolve([t(1), t(2)]);
    await settle();
    expect(store.getState().most_played).toMatchObject({ status: "ready", tracks: [t(1), t(2)] });
    void store.load("most_played");
    expect(store.getState().most_played).toMatchObject({ status: "loading", tracks: [t(1), t(2)] });
  });

  it("errors are per view", async () => {
    const { api, lists } = controllableApi();
    const store = createLibraryStore(api);
    void store.load("recently_added");
    lists[0].reject(new Error("disk full"));
    await settle();
    expect(store.getState().recently_added).toMatchObject({ status: "error", error: "disk full" });
    expect(store.getState().most_played.status).toBe("idle");
  });

  it("a late response never overwrites a newer one", async () => {
    const { api, lists } = controllableApi();
    const store = createLibraryStore(api);
    void store.load("recently_played");
    void store.load("recently_played");
    lists[1].resolve([t(2)]);
    await settle();
    lists[0].resolve([t(1)]);
    await settle();
    expect(store.getState().recently_played.tracks).toEqual([t(2)]);
  });

  it("invalidate refreshes only views that have been shown", async () => {
    const { api, lists } = controllableApi();
    const store = createLibraryStore(api);
    void store.load("most_played");
    lists[0].resolve([]);
    await settle();
    store.invalidate();
    expect(lists.map((l) => l.view)).toEqual(["most_played", "most_played"]);
  });

  it("remove is immediate everywhere, and undone if it fails", async () => {
    const { api, lists, removed, failRemove } = controllableApi();
    const store = createLibraryStore(api);
    void store.load("most_played");
    void store.load("recently_added");
    lists[0].resolve([t(1), t(2)]);
    lists[1].resolve([t(2), t(3)]);
    await settle();

    await store.remove(2);
    expect(store.getState().most_played.tracks).toEqual([t(1)]);
    expect(store.getState().recently_added.tracks).toEqual([t(3)]);
    expect(removed).toEqual([2]);

    failRemove(new Error("locked"));
    await store.remove(1);
    expect(store.getState().most_played.tracks).toEqual([t(1)]);
    expect(store.getState().notice).toContain("locked");
    store.dismissNotice();
    expect(store.getState().notice).toBeNull();
  });
});
