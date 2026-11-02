import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import { buildProfile, type TrackSignals } from "../recommendations/profile";
import { artistsForYou, explainPick, genreExploration, genreTaste, sharedTags, tastePreference } from "./discovery";
import { effectiveTags, type ArtistMeta, type ArtistTag } from "./store";
import { tagLabel, type Tag } from "./tags";

const tag = (t: string, kind: Tag["kind"], weight = 1): Tag => ({ tag: t, kind, weight, source: "lastfm" });
const meta = (name: string, tags: Tag[], similar: [string, number][] = []): ArtistMeta => ({
  key: name.toLowerCase(), name, mbid: null, sameAs: null, country: null, fetchedAt: 1, tags,
  similar: similar.map(([n, match]) => ({ key: n.toLowerCase(), name: n, match })),
});

/** A song by `artist` you've played `plays` times (and skipped `skips`). */
function song(artist: string, id: string, plays: number, skips = 0, favorite = false): TrackSignals {
  const track: LibraryTrack = {
    id: 1, source: "t", sourceId: id, title: id, artistId: null, artistName: artist, albumId: null, albumTitle: null, durationMs: 1,
    artworkUrl: null, thumbnailUrl: null, sourceUrl: null, createdAt: 0, lastPlayedAt: null, playCount: plays, libraryAddedAt: 0,
  };
  return { track, plays, totalPlays: plays, completedPlays: plays, avgCompletion: 1, recentPlays: 0, skips, lastSkippedAt: 0, favorite, playlistAdds: 0, importedAdds: 0 };
}

function world(metas: ArtistMeta[], songs: TrackSignals[]) {
  const all = new Map(metas.map((m) => [m.key, m]));
  const tagsOf = (name: string): ArtistTag[] => effectiveTags(name.toLowerCase(), name, all);
  const profile = buildProfile(songs);
  return { all, tagsOf, profile, taste: genreTaste(profile, tagsOf) };
}

describe("genre taste", () => {
  it("weighs each artist's tags by how much you like the artist; subgenres lift their parents", () => {
    const { taste } = world(
      [meta("Hichkas", [tag("persian rap", "genre"), tag("dark", "mood", 0.6)]), meta("Coldplay", [tag("pop rock", "genre")])],
      [song("Hichkas", "a", 30, 0, true), song("Hichkas", "b", 20), song("Coldplay", "c", 2)],
    );
    expect(taste.get("persian rap")!.score).toBe(1);
    expect(taste.get("rap")!.score).toBeCloseTo(0.5);
    expect(taste.get("hip hop")!.score).toBeCloseTo(0.25);
    expect(taste.get("dark")!.score).toBeCloseTo(0.6);
    expect(taste.get("pop rock")!.score).toBeLessThan(0.3);
  });

  it("artists you mostly skip count against their genres", () => {
    const { taste } = world(
      [meta("Liked", [tag("trip hop", "genre")]), meta("Skipped", [tag("edm", "genre"), tag("trip hop", "genre", 0.3)])],
      [song("Liked", "a", 10), song("Skipped", "b", 0, 5)],
    );
    expect(taste.has("edm")).toBe(false);
    expect(taste.get("trip hop")!.score).toBe(1);
  });
});

describe("artists for you", () => {
  const metas = [
    meta("Portishead", [tag("trip hop", "genre"), tag("dark", "mood")], [["Massive Attack", 1], ["Tricky", 0.7], ["Coldplay", 0.2]]),
    meta("Massive Attack", [tag("trip hop", "genre")], [["Tricky", 0.8], ["Portishead", 1]]),
    meta("Tricky", [tag("trip hop", "genre"), tag("dark", "mood")]),
    meta("Coldplay", [tag("pop rock", "genre")]),
  ];

  it("similar to several of yours, in genres you like: ranked first, with why", () => {
    const { all, tagsOf, profile, taste } = world(metas, [song("Portishead", "a", 20), song("Massive Attack", "b", 10)]);
    const picks = artistsForYou(profile, all, tagsOf, taste);
    expect(picks.map((p) => p.name)).toEqual(["Tricky", "Coldplay"]);
    const tricky = picks[0];
    expect(tricky.similarity).toBeCloseTo(1 - 0.3 * 0.2); // named by both
    expect(tricky.because).toEqual(["Portishead", "Massive Attack"]);
    expect(tricky.youLike).toEqual(["trip hop", "dark"]);
    expect(explainPick(tricky, tagLabel)).toBe("Similar to Portishead and Massive Attack · Trip hop");
    expect(picks[1].preference).toBeLessThan(tricky.preference); // pop rock: not your genre
  });

  it("never suggests an artist you already play, or skip, or left out", () => {
    const { all, tagsOf, profile, taste } = world(metas, [song("Portishead", "a", 20), song("Tricky", "t", 0, 4)]);
    const names = artistsForYou(profile, all, tagsOf, taste).map((p) => p.name);
    expect(names).not.toContain("Portishead");
    expect(names).not.toContain("Tricky");
    expect(artistsForYou(profile, all, tagsOf, taste, { excluded: new Set(["massive attack"]) }).map((p) => p.name)).not.toContain("Massive Attack");
  });

  it("similarity and preference are separate: alike but in a genre you avoid ranks below", () => {
    const { all, tagsOf, profile, taste } = world(
      [
        meta("Mine", [tag("persian rap", "genre")], [["Alike", 0.9], ["Close", 0.6]]),
        meta("Alike", [tag("edm", "genre")]),
        meta("Close", [tag("persian rap", "genre")]),
      ],
      [song("Mine", "a", 20)],
    );
    const picks = artistsForYou(profile, all, tagsOf, taste);
    const alike = picks.find((p) => p.name === "Alike")!;
    const close = picks.find((p) => p.name === "Close")!;
    expect(alike.similarity).toBeGreaterThan(close.similarity);
    expect(close.preference).toBeGreaterThan(alike.preference);
    expect(picks[0].name).toBe("Close");
  });
});

describe("helpers", () => {
  it("shared tags, and preference for an artist's tags", () => {
    const a: ArtistTag[] = [{ tag: "trip hop", kind: "genre", weight: 1, from: [] }, { tag: "dark", kind: "mood", weight: 0.5, from: [] }];
    const b: ArtistTag[] = [{ tag: "dark", kind: "mood", weight: 1, from: [] }, { tag: "trip hop", kind: "genre", weight: 0.4, from: [] }];
    expect(sharedTags(a, b)).toEqual(["dark", "trip hop"]);
    expect(tastePreference([], new Map())).toBeNull();
    expect(tastePreference(a, new Map([["trip hop", { tag: "trip hop", kind: "genre", score: 1 }]]))).toBeCloseTo(1 / 1.5);
  });
});

describe("genre exploration", () => {
  it("more of your genre, and a neighbour you hardly play (tagged together on artists), with artists new to you", () => {
    const { all, tagsOf, taste } = world(
      [
        meta("Hichkas", [tag("persian rap", "genre")]),
        meta("Yas", [tag("persian rap", "genre")]),
        meta("Shayea", [tag("persian rap", "genre"), tag("persian trap", "genre", 0.8)]),
        meta("Sepehr", [tag("persian trap", "genre")]),
        meta("Coldplay", [tag("pop rock", "genre")]),
      ],
      [song("Hichkas", "a", 30)],
    );
    const isNew = (key: string) => key !== "hichkas";
    const found = genreExploration(taste, all, tagsOf, isNew);
    expect(found.deeper).toEqual({ genre: "persian rap", artists: ["Yas", "Shayea"] });
    expect(found.next).toEqual({ genre: "persian trap", near: "persian rap", artists: ["Sepehr", "Shayea"] });
  });

  it("nothing known about your taste yet: nothing to explore", () => {
    const { all, tagsOf, taste } = world([meta("X", [])], []);
    expect(genreExploration(taste, all, tagsOf, () => true)).toEqual({ deeper: null, next: null });
  });
});
