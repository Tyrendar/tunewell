import { describe, expect, it } from "vitest";
import { buildProfile, type TrackSignals } from "../recommendations/profile";
import { genreMixOf, genreShares, mixWithLiked, withLikedGenres } from "./musicInfo";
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

describe("genres you said you like", () => {
  it("count in your genre taste at least as a good part of it, their parents less; what you play more stays", () => {
    const taste = new Map([["jazz", { tag: "jazz", kind: "genre" as const, score: 1 }], ["rap", { tag: "rap", kind: "genre" as const, score: 0.1 }]]);
    const out = withLikedGenres(taste, [{ tag: "persian rap", kind: "genre" }, { tag: "jazz", kind: "genre" }, { tag: "arabic", kind: "scene" }]);
    expect(out.get("jazz")!.score).toBe(1);
    expect(out.get("persian rap")!.score).toBeCloseTo(0.6);
    expect(out.get("rap")!.score).toBeCloseTo(0.3);
    expect(out.get("hip hop")!.score).toBeCloseTo(0.15);
    expect(out.get("arabic")).toEqual({ tag: "arabic", kind: "scene", score: 0.6 });
    expect(taste.get("rap")!.score).toBe(0.1); // the taste given is left as it was
  });

  it("take a quarter of your mix, or all of it while your listening says nothing of genres; scenes aren't genres", () => {
    const mix = mixWithLiked(new Map([["jazz", 1]]), [{ tag: "rock", kind: "genre" }, { tag: "arabic", kind: "scene" }]);
    expect(total(mix)).toBeCloseTo(1, 6);
    expect(mix.get("jazz")).toBeCloseTo(0.75);
    expect(mix.get("rock")).toBeCloseTo(0.25);
    expect(mixWithLiked(new Map(), [{ tag: "rock", kind: "genre" }]).get("rock")).toBeCloseTo(1);
    expect(mixWithLiked(new Map([["jazz", 1]]), [{ tag: "arabic", kind: "scene" }])).toEqual(new Map([["jazz", 1]]));
  });
});
