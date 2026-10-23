import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import type { SourceTrack } from "../sources";
import type { PlaylistsApi } from "./playlistsApi";
import { createPlaylistsStore } from "./playlistsStore";
import { duplicateEntries, type PlaylistDetail, type PlaylistEntry, type PlaylistSummary } from "./types";

const summary = (id: number, name: string, trackCount = 0): PlaylistSummary => ({
  id, name, createdAt: 1, updatedAt: 1, lastPlayedAt: null, trackCount, coverUrls: [],
});
const entry = (entryId: number, title: string): PlaylistEntry => ({
  // The same title is the same song.
  entryId, position: entryId - 1, addedAt: 1, track: { id: title.charCodeAt(0), title, sourceId: title } as LibraryTrack,
});
const detail = (id: number, titles: string[]): PlaylistDetail => ({
  ...summary(id, `P${id}`, titles.length),
  entries: titles.map((t, i) => entry(i + 1, t)),
});
const song = { source: "youtube", sourceId: "x", title: "X" } as SourceTrack;

function fakeApi(overrides: Partial<PlaylistsApi> = {}) {
  const calls: string[] = [];
  const api: PlaylistsApi = {
    list: async () => [summary(1, "Workout", 3), summary(2, "Chill")],
    get: async (id) => detail(id, ["a", "b", "c"]),
    create: async (name) => summary(9, name),
    rename: async (id, name) => void calls.push(`rename ${id} ${name}`),
    delete: async (id) => void calls.push(`delete ${id}`),
    addTrack: async (id) => summary(id, "Workout", 4),
    removeEntry: async (e) => void calls.push(`remove ${e}`),
    moveEntry: async (e, p) => void calls.push(`move ${e} ${p}`),
    markPlayed: async (id) => void calls.push(`played ${id}`),
    removeDuplicates: async (id) => (calls.push(`dedupe ${id}`), 1),
    containing: async () => [],
    ...overrides,
  };
  return { api, calls };
}
const titles = (s: ReturnType<typeof createPlaylistsStore>) => s.getState().detail.playlist!.entries.map((e) => e.track.title);
const boom = async () => {
  throw new Error("locked");
};

describe("duplicates", () => {
  it("every copy after the first of a song is one", () => {
    const list = detail(1, ["a", "b", "a", "c", "b", "a"]).entries;
    expect([...duplicateEntries(list)]).toEqual([3, 5, 6]);
    expect(duplicateEntries(detail(1, ["a", "b"]).entries).size).toBe(0);
  });

  it("removing them reloads the playlist and its summary", async () => {
    let shown = ["a", "b", "a"];
    const { api, calls } = fakeApi({ get: async (id) => ({ ...detail(id, shown), duplicates: shown.length === 3 ? 1 : 0 }) });
    const store = createPlaylistsStore(api);
    await store.loadList();
    await store.loadDetail(1);
    shown = ["a", "b"];
    expect(await store.removeDuplicates(1)).toBe(1);
    expect(calls).toContain("dedupe 1");
    expect(titles(store)).toEqual(["a", "b"]);
    expect(store.getState().list.playlists[0]).toMatchObject({ trackCount: 2, duplicates: 0 });
    expect("entries" in store.getState().list.playlists[0]).toBe(false);
  });

  it("removing an entry updates the playlist's duplicate count", async () => {
    const { api } = fakeApi({ get: async (id) => detail(id, ["a", "b", "a"]) });
    const store = createPlaylistsStore(api);
    await store.loadList();
    await store.loadDetail(1);
    await store.removeEntry(3);
    expect(store.getState().list.playlists[0]).toMatchObject({ trackCount: 2, duplicates: 0 });
  });
});

describe("playlists store", () => {
  it("loads the list and a playlist", async () => {
    const store = createPlaylistsStore(fakeApi().api);
    await store.loadList();
    expect(store.getState().list.playlists.map((p) => p.name)).toEqual(["Workout", "Chill"]);
    await store.loadDetail(1);
    expect(titles(store)).toEqual(["a", "b", "c"]);
  });

  it("create appends the new playlist", async () => {
    const store = createPlaylistsStore(fakeApi().api);
    await store.loadList();
    const created = await store.create("Driving");
    expect(created.id).toBe(9);
    expect(store.getState().list.playlists.map((p) => p.name)).toEqual(["Workout", "Chill", "Driving"]);
  });

  it("rename shows at once in the list and the open playlist, trimmed", async () => {
    const { api, calls } = fakeApi();
    const store = createPlaylistsStore(api);
    await store.loadList();
    await store.loadDetail(1);
    await store.rename(1, "  Gym  ");
    expect(store.getState().list.playlists[0].name).toBe("Gym");
    expect(store.getState().detail.playlist!.name).toBe("Gym");
    expect(calls).toEqual(["rename 1 Gym"]);
  });

  it("a failed edit is undone with a notice", async () => {
    const store = createPlaylistsStore(fakeApi({ rename: boom, delete: boom }).api);
    await store.loadList();
    await store.rename(1, "Gym");
    expect(store.getState().list.playlists[0].name).toBe("Workout");
    expect(store.getState().notice).toContain("locked");
    await store.delete(2);
    expect(store.getState().list.playlists).toHaveLength(2);
  });

  it("deleting the open playlist closes it", async () => {
    const store = createPlaylistsStore(fakeApi().api);
    await store.loadList();
    await store.loadDetail(1);
    await store.delete(1);
    expect(store.getState().detail).toMatchObject({ id: null, playlist: null });
    expect(store.getState().list.playlists.map((p) => p.id)).toEqual([2]);
  });

  it("remove renumbers positions and updates counts everywhere", async () => {
    const { api, calls } = fakeApi();
    const store = createPlaylistsStore(api);
    await store.loadList();
    await store.loadDetail(1);
    await store.removeEntry(2);
    expect(titles(store)).toEqual(["a", "c"]);
    expect(store.getState().detail.playlist!.entries.map((e) => e.position)).toEqual([0, 1]);
    expect(store.getState().list.playlists[0].trackCount).toBe(2);
    expect(calls).toEqual(["remove 2"]);
  });

  it("move reorders like the database (clamped) and is undone on failure", async () => {
    const { api, calls } = fakeApi();
    const store = createPlaylistsStore(api);
    await store.loadDetail(1);
    await store.moveEntry(3, 0);
    expect(titles(store)).toEqual(["c", "a", "b"]);
    await store.moveEntry(3, 99);
    expect(titles(store)).toEqual(["a", "b", "c"]);
    expect(calls).toEqual(["move 3 0", "move 3 2"]);

    const failing = createPlaylistsStore(fakeApi({ moveEntry: boom }).api);
    await failing.loadDetail(1);
    await failing.moveEntry(1, 2);
    expect(titles(failing)).toEqual(["a", "b", "c"]);
  });

  it("adding updates the count and refreshes the open playlist", async () => {
    let gets = 0;
    const store = createPlaylistsStore(fakeApi({ get: async (id) => (gets++, detail(id, ["a"])) }).api);
    await store.loadList();
    await store.loadDetail(1);
    await store.addTrack(1, song);
    expect(store.getState().list.playlists[0].trackCount).toBe(4);
    expect(gets).toBe(2);
  });

  it("playing a playlist is recorded; a failure to record doesn't disturb anything", async () => {
    const { api, calls } = fakeApi();
    const store = createPlaylistsStore(api);
    await store.loadList();
    await store.markPlayed(1, 777);
    expect(calls).toEqual(["played 1"]);
    expect(store.getState().list.playlists[0].lastPlayedAt).toBe(777);

    const quiet = console.error;
    console.error = () => {};
    try {
      const failing = createPlaylistsStore(fakeApi({ markPlayed: boom }).api);
      await failing.loadList();
      await failing.markPlayed(1);
      expect(failing.getState().notice).toBeNull();
    } finally {
      console.error = quiet;
    }
  });

  it("adding failure is thrown to the caller", async () => {
    const store = createPlaylistsStore(fakeApi({ addTrack: boom }).api);
    await expect(store.addTrack(1, song)).rejects.toThrow("locked");
  });

  it("a slow response for a previously opened playlist doesn't replace the current one", async () => {
    let release: (d: PlaylistDetail) => void = () => {};
    const store = createPlaylistsStore(
      fakeApi({ get: (id) => (id === 1 ? new Promise((r) => (release = r)) : Promise.resolve(detail(2, ["z"]))) }).api,
    );
    const slow = store.loadDetail(1);
    await store.loadDetail(2);
    release(detail(1, ["a"]));
    await slow;
    expect(store.getState().detail.id).toBe(2);
    expect(titles(store)).toEqual(["z"]);
  });
});
