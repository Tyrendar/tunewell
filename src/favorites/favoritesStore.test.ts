import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources";
import type { FavoriteTrack, FavoritesApi } from "./favoritesApi";
import { createFavoritesStore, favoriteKey } from "./favoritesStore";

const song = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist: null, album: null, durationMs: 1, artworkUrl: null, sourceUrl: null,
});
const fav = (id: string) => ({ ...song(id), id: 1, favoritedAt: 1 }) as unknown as FavoriteTrack;

/** An API where the test decides when each call finishes. */
function controllableApi() {
  const calls: { op: string; id: string; resolve: () => void; reject: (e: Error) => void }[] = [];
  const server = new Set<string>(); // what the "database" ends up with
  const api: FavoritesApi = {
    list: async () => [fav("a"), fav("b")],
    add: (t) =>
      new Promise<FavoriteTrack>((resolve, reject) =>
        calls.push({ op: "add", id: t.sourceId, resolve: () => (server.add(t.sourceId), resolve(fav(t.sourceId))), reject }),
      ),
    remove: (t) =>
      new Promise<boolean>((resolve, reject) =>
        calls.push({ op: "remove", id: t.sourceId, resolve: () => (server.delete(t.sourceId), resolve(true)), reject }),
      ),
  };
  return { api, calls, server };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("favorites store", () => {
  it("load fills the list and the heart set", async () => {
    const store = createFavoritesStore(controllableApi().api);
    await store.load();
    expect(store.getState().status).toBe("ready");
    expect(store.isFavorite(song("a"))).toBe(true);
    expect(store.isFavorite(song("z"))).toBe(false);
  });

  it("hearting is instant; the list gains the saved song when the database confirms", async () => {
    const { api, calls } = controllableApi();
    const store = createFavoritesStore(api);
    void store.toggle(song("x"));
    expect(store.isFavorite(song("x"))).toBe(true);
    expect(store.getState().tracks).toEqual([]);
    await settle(); // the call starts after any earlier change to this song
    calls[0].resolve();
    await settle();
    expect(store.getState().tracks.map(favoriteKey)).toEqual(["youtube:x"]);
  });

  it("unhearting removes it from the list at once", async () => {
    const { api, calls } = controllableApi();
    const store = createFavoritesStore(api);
    await store.load();
    void store.toggle(song("a"));
    expect(store.isFavorite(song("a"))).toBe(false);
    expect(store.getState().tracks.map((t) => t.sourceId)).toEqual(["b"]);
    await settle();
    calls[0].resolve();
  });

  it("a failed change is undone with a notice", async () => {
    const { api, calls } = controllableApi();
    const store = createFavoritesStore(api);
    await store.load();
    void store.toggle(song("a"));
    await settle();
    calls[0].reject(new Error("disk full"));
    await settle();
    expect(store.isFavorite(song("a"))).toBe(true);
    expect(store.getState().tracks.map((t) => t.sourceId)).toEqual(["a", "b"]);
    expect(store.getState().notice).toContain("disk full");

    void store.toggle(song("x"));
    await settle();
    calls[1].reject(new Error("locked"));
    await settle();
    expect(store.isFavorite(song("x"))).toBe(false);
  });

  it("a quick double-click ends consistent: the database calls run in order", async () => {
    const { api, calls, server } = controllableApi();
    const store = createFavoritesStore(api);
    void store.toggle(song("x")); // add
    void store.toggle(song("x")); // remove, before the add finished
    await settle();
    expect(calls.map((c) => c.op)).toEqual(["add"]); // remove waits for the add
    calls[0].resolve();
    await settle();
    expect(calls.map((c) => c.op)).toEqual(["add", "remove"]);
    calls[1].resolve();
    await settle();
    expect(store.isFavorite(song("x"))).toBe(false);
    expect(store.getState().tracks).toEqual([]);
    expect(server.has("x")).toBe(false);
  });

  it("different songs don't wait for each other", async () => {
    const { api, calls } = controllableApi();
    const store = createFavoritesStore(api);
    void store.toggle(song("x"));
    void store.toggle(song("y"));
    await settle();
    expect(calls.map((c) => c.id)).toEqual(["x", "y"]);
  });
});
