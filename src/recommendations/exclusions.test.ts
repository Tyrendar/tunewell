import { describe, expect, it, vi } from "vitest";
import type { LibraryTrack } from "../library/types";
import type { SourceTrack } from "../sources/types";
import { createExclusions } from "./exclusions";

const song = { source: "youtube", sourceId: "bs1", title: "Baby Shark" } as SourceTrack;

function fake() {
  const saved = { playlistIds: [3], tracks: [] as LibraryTrack[] };
  const changed = vi.fn();
  const store = createExclusions({
    load: async () => structuredClone(saved),
    setTrack: async (t, excluded) => {
      saved.tracks = excluded ? [{ ...t, id: 1, artistName: null } as unknown as LibraryTrack] : [];
    },
    setPlaylist: async (id, excluded) => {
      saved.playlistIds = excluded ? [...saved.playlistIds, id] : saved.playlistIds.filter((p) => p !== id);
    },
    changed,
  });
  return { store, changed };
}

describe("taste profile exclusions", () => {
  it("songs and playlists are left out and taken back in; each change rebuilds the recommendations", async () => {
    const { store, changed } = fake();
    await store.load();
    expect(store.isPlaylistExcluded(3)).toBe(true);
    expect(store.isTrackExcluded(song)).toBe(false);

    await store.setTrack(song, true);
    expect(store.isTrackExcluded(song)).toBe(true);
    expect(store.getState().list.map((t) => t.title)).toEqual(["Baby Shark"]);
    await store.setPlaylist(7, true);
    expect([...store.getState().playlists]).toEqual([3, 7]);
    await store.setPlaylist(3, false);
    await store.setTrack(song, false);
    expect(store.isTrackExcluded(song)).toBe(false);
    expect([...store.getState().playlists]).toEqual([7]);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it("a failed change says so and changes nothing", async () => {
    const { store, changed } = fake();
    await store.load();
    const failing = createExclusions({ load: async () => ({ playlistIds: [], tracks: [] }), setTrack: async () => Promise.reject(new Error("locked")), setPlaylist: async () => {}, changed });
    await expect(failing.setTrack(song, true)).rejects.toThrow("locked");
    expect(failing.isTrackExcluded(song)).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});
