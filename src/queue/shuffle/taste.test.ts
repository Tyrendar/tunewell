import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../../library/types";
import type { TrackSignals } from "../../recommendations/profile";
import { createShuffleTaste, TASTE_MAX_AGE_MS } from "./taste";

const signal = (id: string, s: { inLibrary?: boolean; favorite?: boolean } = {}): TrackSignals => ({
  track: {
    id: 0, source: "t", sourceId: id, title: id, artistId: null, artistName: "A", albumId: null, albumTitle: null,
    durationMs: 1000, artworkUrl: null, thumbnailUrl: null, sourceUrl: null, createdAt: 0, lastPlayedAt: null,
    playCount: 1, libraryAddedAt: s.inLibrary ? 1 : null,
  } as LibraryTrack,
  plays: 1, totalPlays: 1, completedPlays: 1, avgCompletion: 1, recentPlays: 0, skips: 0, lastSkippedAt: null,
  favorite: !!s.favorite, playlistAdds: 0, importedAdds: 0,
});

describe("shuffle taste", () => {
  it("reads the taste profile, and again only once it's old", async () => {
    let reads = 0;
    let time = 0;
    const taste = createShuffleTaste({ signals: async () => (reads++, [signal("a", { inLibrary: true })]), followed: async () => [], now: () => time });
    expect(taste.profile()).toBeNull();
    await taste.refresh();
    expect(taste.profile()?.byKey.has("t:a")).toBe(true);
    time += TASTE_MAX_AGE_MS - 1;
    await taste.refresh();
    expect(reads).toBe(1);
    time += 1;
    await taste.refresh();
    expect(reads).toBe(2);
  });

  it("your library for Shuffle library: songs in the library and favorites, not songs removed from it", async () => {
    const taste = createShuffleTaste({
      signals: async () => [signal("kept", { inLibrary: true }), signal("removed"), signal("fav", { favorite: true })],
      followed: async () => {
        throw new Error("offline");
      },
    });
    expect((await taste.librarySongs()).map((t) => t.sourceId)).toEqual(["kept", "fav"]);
  });

  it("says so when the library can't be read", async () => {
    const taste = createShuffleTaste({ signals: async () => Promise.reject(new Error("db")), followed: async () => [] });
    await expect(taste.librarySongs()).rejects.toThrow("Couldn't read your library.");
  });
});
