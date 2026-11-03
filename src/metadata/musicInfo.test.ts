import { describe, expect, it } from "vitest";
import { buildProfile, type TrackSignals } from "../recommendations/profile";
import { genreMixOf, genreShares } from "./musicInfo";
import type { ArtistTag } from "./store";

const tag = (t: string, weight: number, kind: ArtistTag["kind"] = "genre"): ArtistTag => ({ tag: t, kind, weight, from: ["lastfm"] });
const total = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

describe("genre mix", () => {
  it("an artist's genres as shares: the strongest few, their parents in part, moods and faint tags left out", () => {
    const shares = genreShares([tag("persian rap", 1), tag("dark", 1, "mood"), tag("trap", 0.5), tag("pop", 0.1)]);
    expect(total(shares)).toBeCloseTo(1, 6);
    expect(shares.get("persian rap")!).toBeGreaterThan(shares.get("rap")!);
    expect(shares.get("rap")!).toBeGreaterThan(0);
    expect(shares.has("dark")).toBe(false);
    expect(shares.has("pop")).toBe(false);
    expect(genreShares([tag("dark", 1, "mood")]).size).toBe(0);
  });

  it("your mix: each artist's genres as much as you like the artist", () => {
    const sig = (artist: string, plays: number): TrackSignals => ({
      track: { source: "t", sourceId: `${artist}${plays}`, artistName: artist } as TrackSignals["track"],
      plays, totalPlays: plays, completedPlays: plays, avgCompletion: 1, recentPlays: 0, skips: 0, lastSkippedAt: null,
      favorite: false, playlistAdds: 0, importedAdds: 0,
    });
    const profile = buildProfile([sig("Rapper", 40), sig("Jazz Trio", 3)]);
    const mix = genreMixOf(profile, (name) => new Map([[name === "Rapper" ? "rap" : "jazz", 1]]));
    expect(total(mix)).toBeCloseTo(1, 6);
    expect(mix.get("rap")!).toBeGreaterThan(mix.get("jazz")!);
    expect(mix.get("jazz")!).toBeGreaterThan(0.1);
  });
});
