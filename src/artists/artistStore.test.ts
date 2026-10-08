import { describe, expect, it } from "vitest";
import type { Album, ArtistPage } from "../sources/types";
import { ARTIST_CACHE_MS, artistRefsOf, createArtistStore, type ArtistApi } from "./artistStore";

const page = (id: string, name: string) => ({ id, name, popular: [], albums: [], singles: [], appearsOn: [], related: [] }) as unknown as ArtistPage;

function fakeApi() {
  const calls: string[] = [];
  const gates = new Map<string, () => void>();
  const api: ArtistApi = {
    async find(name) {
      calls.push(`find ${name}`);
      if (name === "Nobody") throw { code: "not_found", message: "no artist named 'Nobody'" };
      return { id: `id-${name}`, name, artworkUrl: null };
    },
    async get(id) {
      calls.push(`get ${id}`);
      if (gates.has(id)) await new Promise<void>((r) => gates.set(id, r));
      return page(id, id.replace("id-", ""));
    },
    async album(id) {
      calls.push(`album ${id}`);
      return { id, title: "OK Computer", tracks: [] } as unknown as Album;
    },
  };
  return { api, calls, gate: (id: string) => gates.set(id, () => {}), release: (id: string) => gates.get(id)!() };
}

describe("artist store", () => {
  it("opens by id directly, or finds the artist by name once and remembers it", async () => {
    const { api, calls } = fakeApi();
    const store = createArtistStore(api);
    await store.open({ name: "Radiohead", id: "UC1" });
    expect(store.getState().page).toMatchObject({ status: "ready", value: { id: "UC1" } });
    await store.open({ name: "Portishead", id: null });
    await store.open({ name: "portishead ", id: null });
    expect(calls).toEqual(["get UC1", "find Portishead", "get id-Portishead"]); // second time: cached, nothing asked
  });

  it("pages are fetched again after a while", async () => {
    let t = 0;
    const { api, calls } = fakeApi();
    const store = createArtistStore(api, () => t);
    await store.open({ name: "A", id: "UC1" });
    t = ARTIST_CACHE_MS + 1;
    await store.open({ name: "A", id: "UC1" });
    expect(calls).toEqual(["get UC1", "get UC1"]);
  });

  it("an artist that can't be found is an error with the reason", async () => {
    const store = createArtistStore(fakeApi().api);
    await store.open({ name: "Nobody", id: null });
    expect(store.getState().page).toMatchObject({ status: "error", error: "no artist named 'Nobody'" });
  });

  it("clicking quickly between artists shows the last one, not the slowest", async () => {
    const { api, gate, release } = fakeApi();
    const store = createArtistStore(api);
    gate("UC-slow");
    const slow = store.open({ name: "Slow", id: "UC-slow" });
    await new Promise((r) => setTimeout(r, 0));
    await store.open({ name: "Fast", id: "UC-fast" });
    release("UC-slow");
    await slow;
    expect(store.getState().page.value?.id).toBe("UC-fast");
  });

  it("albums load once and are kept", async () => {
    const { api, calls } = fakeApi();
    const store = createArtistStore(api);
    await store.open({ name: "A", id: "UC1" });
    await store.openAlbum("MPREb_1");
    await store.openAlbum("MPREb_1");
    expect(calls.filter((c) => c.startsWith("album"))).toEqual(["album MPREb_1"]);
    expect(store.getState().albums.MPREb_1.status).toBe("ready");
  });

  it("a song's artists: its references, or its names split apart", () => {
    expect(artistRefsOf({ artist: "X", artistRefs: [{ name: "Daft Punk", id: "UC9" }] })).toEqual([{ name: "Daft Punk", id: "UC9" }]);
    expect(artistRefsOf({ artist: "Daft Punk, Pharrell Williams" })).toEqual([
      { name: "Daft Punk", id: null },
      { name: "Pharrell Williams", id: null },
    ]);
    expect(artistRefsOf({ artist: null })).toEqual([]);
  });
});
