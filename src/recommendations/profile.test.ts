import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import { buildProfile, trackScore, type TrackSignals } from "./profile";

const sig = (id: string, artist: string, patch: Partial<TrackSignals> = {}): TrackSignals => ({
  track: { source: "youtube", sourceId: id, title: id, artistName: artist } as LibraryTrack,
  plays: 0, totalPlays: 0, completedPlays: 0, avgCompletion: null, recentPlays: 0, skips: 0, lastSkippedAt: null,
  favorite: false, playlistAdds: 0, importedAdds: 0, ...patch,
});

describe("playlists and followed artists", () => {
  it("songs in your playlists count, imported ones too (nearly as much as added by hand)", () => {
    const none = trackScore(sig("a", "X"));
    const imported = trackScore(sig("a", "X", { importedAdds: 1 }));
    const byHand = trackScore(sig("a", "X", { playlistAdds: 1 }));
    expect(imported - none).toBeGreaterThanOrEqual(1);
    expect(byHand).toBeGreaterThan(imported);
    // A song kept in three playlists counts more than in one.
    expect(trackScore(sig("a", "X", { importedAdds: 3 }))).toBeGreaterThan(imported);
  });

  it("artists you follow count, even with nothing of theirs played yet", () => {
    const p = buildProfile([sig("a", "Played", { plays: 2, totalPlays: 2 })], { followed: ["Followed Only", "played"] });
    expect(p.artists.map((a) => a.name)).toEqual(["Played", "Followed Only"]);
    expect(p.artists[0].followed).toBe(true); // matched case-insensitively
    expect(p.artists[1].score).toBeGreaterThan(0);
  });

  it("an artist you follow is never treated as disliked", () => {
    const p = buildProfile([sig("a", "Skipped", { skips: 5 })], { followed: ["Skipped"] });
    expect(p.dislikedArtists.has("skipped")).toBe(false);
  });
});

describe("left out of the taste profile", () => {
  it("excluded songs don't count; their artists are kept out unless liked elsewhere", () => {
    const p = buildProfile([
      sig("a", "Liked", { plays: 5, totalPlays: 5 }),
      sig("k1", "Kids Band", { plays: 40, totalPlays: 40, favorite: true, excluded: true }),
      sig("k2", "Kids Band, Liked", { plays: 3, totalPlays: 3, excluded: true }),
    ]);
    expect(p.tracks.map((t) => t.key)).toEqual(["youtube:a"]);
    expect(p.artists.map((a) => a.name)).toEqual(["Liked"]);
    expect([...p.excludedTracks]).toEqual(["youtube:k1", "youtube:k2"]);
    expect([...p.excludedArtists]).toEqual(["kids band"]);
  });
});

describe("song scores", () => {
  it("more plays score higher, with diminishing returns", () => {
    const s = (n: number) => trackScore(sig("a", "X", { plays: n, totalPlays: n, avgCompletion: 1 }));
    expect(s(2)).toBeGreaterThan(s(1));
    expect(s(11) - s(10)).toBeLessThan(s(2) - s(1)); // the 11th play adds less than the 2nd
    expect(s(20)).toBeGreaterThan(s(10)); // ...but more plays still mean more
  });

  it("hearing songs through beats giving up halfway", () => {
    const heard = trackScore(sig("a", "X", { plays: 3, totalPlays: 3, avgCompletion: 1 }));
    const halfway = trackScore(sig("a", "X", { plays: 3, totalPlays: 3, avgCompletion: 0.5 }));
    expect(heard).toBeGreaterThan(halfway);
  });

  it("favorites and songs added to playlists by hand count; imports only a little", () => {
    const base = trackScore(sig("a", "X"));
    expect(trackScore(sig("a", "X", { favorite: true }))).toBeGreaterThan(base + 2);
    const byHand = trackScore(sig("a", "X", { playlistAdds: 1 }));
    const imported = trackScore(sig("a", "X", { importedAdds: 1 }));
    expect(byHand).toBeGreaterThan(imported);
    expect(imported).toBeGreaterThan(base);
  });

  it("skips count against a song", () => {
    expect(trackScore(sig("a", "X", { plays: 1, totalPlays: 1, skips: 3 }))).toBeLessThan(trackScore(sig("a", "X", { plays: 1, totalPlays: 1 })));
    expect(trackScore(sig("a", "X", { skips: 2 }))).toBeLessThan(0);
  });

  it("recent listening counts on top of all-time", () => {
    expect(trackScore(sig("a", "X", { plays: 4, totalPlays: 4, recentPlays: 4 }))).toBeGreaterThan(trackScore(sig("a", "X", { plays: 4, totalPlays: 4 })));
  });
});

describe("taste profile", () => {
  const profile = buildProfile([
    sig("a1", "Radiohead", { plays: 10, totalPlays: 10, avgCompletion: 0.95, favorite: true }),
    sig("a2", "Radiohead, Thom Yorke", { plays: 4, totalPlays: 4, avgCompletion: 0.9 }),
    sig("b1", "Portishead", { plays: 2, totalPlays: 2, avgCompletion: 0.9 }),
    sig("c1", "Annoying Band", { skips: 4 }),
    sig("c2", "Annoying Band", { plays: 1, totalPlays: 1, skips: 3 }),
  ]);

  it("ranks artists by what was listened to; featured artists count partly", () => {
    expect(profile.artists.map((a) => a.name)).toEqual(["Radiohead", "Portishead", "Thom Yorke"]);
  });

  it("mostly-skipped artists and skipped-more-than-played songs are marked as disliked", () => {
    expect(profile.dislikedArtists.has("annoying band")).toBe(true);
    expect([...profile.dislikedTracks].sort()).toEqual(["youtube:c1", "youtube:c2"]);
    expect(profile.artists.some((a) => a.name === "Annoying Band")).toBe(false);
  });

  it("songs are sorted by score", () => {
    expect(profile.tracks[0].key).toBe("youtube:a1");
  });
});
