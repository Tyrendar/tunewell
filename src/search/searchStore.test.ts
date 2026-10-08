import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceError, type MusicSource, type SearchResult } from "../sources";
import { createSearchStore, DEBOUNCE_MS, SEARCH_CACHE_SIZE, SEARCH_CACHE_TTL_MS } from "./searchStore";

const track = (id: string, title = id): SearchResult => ({
  source: "test",
  sourceId: id,
  title,
  artist: "Artist",
  album: null,
  durationMs: 1000,
  artworkUrl: null,
  sourceUrl: null,
});

/** A source whose searches resolve only when the test says so. */
function controllableSource() {
  const pending: { query: string; resolve: (r: SearchResult[]) => void; reject: (e: unknown) => void }[] = [];
  const source: MusicSource = {
    search: (query) => new Promise((resolve, reject) => pending.push({ query, resolve, reject })),
    getTrack: () => Promise.reject(new Error("unused")),
  };
  return { source, pending };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("search store", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces typing into a single search", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    for (const q of ["r", "ra", "rad", "radio"]) {
      store.setQuery(q);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 50);
    }
    expect(pending).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(50);
    expect(pending.map((p) => p.query)).toEqual(["radio"]);
    expect(store.getState().status).toBe("loading");
  });

  it("shows results and keeps them visible while the next search loads", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("radiohead");
    void store.submit();
    pending[0].resolve([track("a"), track("b")]);
    await flush();
    expect(store.getState()).toMatchObject({ status: "success", resultsQuery: "radiohead" });

    store.setQuery("radiohead creep");
    void store.submit();
    expect(store.getState().status).toBe("loading");
    expect(store.getState().results).toHaveLength(2); // old results stay until new ones arrive
  });

  it("never lets a stale response overwrite a newer one", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("old");
    void store.submit();
    store.setQuery("new");
    void store.submit();

    pending[1].resolve([track("new-result")]);
    await flush();
    pending[0].resolve([track("old-result")]); // arrives late
    await flush();

    expect(store.getState().results.map((r) => r.sourceId)).toEqual(["new-result"]);
    expect(store.getState().resultsQuery).toBe("new");
  });

  it("ignores a late error from a stale search", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("old");
    void store.submit();
    store.setQuery("new");
    void store.submit();
    pending[1].resolve([track("x")]);
    await flush();
    pending[0].reject(new SourceError("network", "offline"));
    await flush();
    expect(store.getState()).toMatchObject({ status: "success", error: null });
  });

  it("treats 'superseded' as silence, not an error", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    pending[0].reject(new SourceError("superseded", "newer search"));
    await flush();
    expect(store.getState().status).toBe("loading"); // still waiting for the newer one
    expect(store.getState().error).toBeNull();
  });

  it("reports errors and can retry", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    pending[0].reject(new SourceError("network", "offline"));
    await flush();
    expect(store.getState()).toMatchObject({ status: "error" });
    expect(store.getState().error?.code).toBe("network");

    void store.retry();
    expect(store.getState()).toMatchObject({ status: "loading", error: null });
    pending[1].resolve([track("a")]);
    await flush();
    expect(store.getState().status).toBe("success");
  });

  it("wraps unexpected errors as source errors", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    pending[0].reject("weird");
    await flush();
    expect(store.getState().error).toBeInstanceOf(SourceError);
    expect(store.getState().error?.code).toBe("source");
  });

  it("clearing the box resets to idle and drops in-flight results", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    store.setQuery("   ");
    expect(store.getState()).toMatchObject({ status: "idle", results: [], query: "   " });
    pending[0].resolve([track("late")]);
    await flush();
    expect(store.getState().results).toEqual([]);
  });

  it("does not repeat a search for the query already shown, unless retried", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    pending[0].resolve([track("a")]);
    await flush();

    store.setQuery("q "); // trailing space: same trimmed query
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    void store.submit();
    expect(pending).toHaveLength(1);
    void store.retry();
    expect(pending).toHaveLength(2);
  });

  it("keeps the selection only if it is still in the new results", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    pending[0].resolve([track("a"), track("b")]);
    await flush();
    store.select("b");

    store.setQuery("q2");
    void store.submit();
    pending[1].resolve([track("b"), track("c")]);
    await flush();
    expect(store.getState().selectedId).toBe("b");

    store.setQuery("q3");
    void store.submit();
    pending[2].resolve([track("c")]);
    await flush();
    expect(store.getState().selectedId).toBeNull();
  });

  it("submit skips the pending debounce instead of searching twice", async () => {
    const { source, pending } = controllableSource();
    const store = createSearchStore(source);
    store.setQuery("q");
    void store.submit();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(pending).toHaveLength(1);
  });

  describe("recent results", () => {
    async function searchFor(store: ReturnType<typeof createSearchStore>, pending: { resolve: (r: SearchResult[]) => void }[], q: string) {
      store.setQuery(q);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      pending.at(-1)!.resolve([track(`${q}-1`)]);
      await flush();
    }

    it("a query searched recently shows at once, without asking the source or waiting", async () => {
      const { source, pending } = controllableSource();
      const store = createSearchStore(source);
      await searchFor(store, pending, "radiohead");
      await searchFor(store, pending, "radioheadx");
      store.setQuery("Radiohead"); // backspace (and different case): no debounce, no network
      await flush();
      expect(pending).toHaveLength(2);
      expect(store.getState()).toMatchObject({ status: "success", resultsQuery: "Radiohead", results: [track("radiohead-1")] });
    });

    it("old results are searched again", async () => {
      let t = 0;
      const { source, pending } = controllableSource();
      const store = createSearchStore(source, DEBOUNCE_MS, () => t);
      await searchFor(store, pending, "a");
      await searchFor(store, pending, "b");
      t = SEARCH_CACHE_TTL_MS + 1;
      store.setQuery("a");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      expect(pending).toHaveLength(3);
    });

    it("Retry always asks the source", async () => {
      const { source, pending } = controllableSource();
      const store = createSearchStore(source);
      await searchFor(store, pending, "a");
      void store.retry();
      expect(pending).toHaveLength(2);
    });

    it("only the most recent queries are kept", async () => {
      const { source, pending } = controllableSource();
      const store = createSearchStore(source);
      for (let i = 0; i <= SEARCH_CACHE_SIZE; i++) await searchFor(store, pending, `q${i}`);
      const before = pending.length;
      store.setQuery(`q${SEARCH_CACHE_SIZE}`); // newest: still remembered
      await flush();
      expect(pending).toHaveLength(before);
      store.setQuery("q0"); // oldest: forgotten
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      expect(pending).toHaveLength(before + 1);
    });

    it("failed searches aren't remembered", async () => {
      const { source, pending } = controllableSource();
      const store = createSearchStore(source);
      store.setQuery("a");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      pending[0].reject(new SourceError("network", "down"));
      await flush();
      store.setQuery("ab");
      store.setQuery("a");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      expect(pending).toHaveLength(2);
    });
  });

  describe("artists, albums and playlists", () => {
    const found = {
      songs: [track("s1")],
      artists: [{ id: "UC1", name: "Radiohead", artworkUrl: null }],
      albums: [],
      playlists: [{ id: "PL1", title: "Hip Hop Classics", author: "DJ", trackCount: 120, artworkUrl: null }],
    };

    it("one search brings every kind; songs stay where they were", async () => {
      const calls: string[] = [];
      const source = { search: async () => [], getTrack: async () => track("x"), searchAll: async (q: string) => (calls.push(q), found) };
      const store = createSearchStore(source);
      store.setQuery("hiphop");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      expect(store.getState()).toMatchObject({ status: "success", results: [track("s1")], more: { playlists: [{ title: "Hip Hop Classics" }] } });
      store.setQuery("hiphopx");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      store.setQuery("hiphop"); // remembered: every kind back at once, no new search
      await flush();
      expect(calls).toEqual(["hiphop", "hiphopx"]);
      expect(store.getState().more.artists).toHaveLength(1);
    });

    it("the filter is kept across searches and when the box is cleared", async () => {
      const source = { search: async () => [], getTrack: async () => track("x"), searchAll: async () => found };
      const store = createSearchStore(source);
      store.setFilter("playlists");
      store.setQuery("jazz");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      store.setQuery("");
      expect(store.getState()).toMatchObject({ filter: "playlists", status: "idle", more: { playlists: [] } });
    });
  });
});
