import { describe, expect, it } from "vitest";
import { ancestors, inferredFromCountry, inferredFromName, interpret, kindOf, normalizeTag, parentGenre, tagLabel } from "./tags";

describe("tag normalization", () => {
  it("one spelling for each genre", () => {
    for (const t of ["Hip-Hop", "hiphop", "hip hop", " HIP  HOP "]) expect(normalizeTag(t)).toBe("hip hop");
    for (const t of ["RnB", "R&B", "rhythm and blues"]) expect(normalizeTag(t)).toBe("r&b");
    for (const t of ["Trip-Hop", "triphop"]) expect(normalizeTag(t)).toBe("trip hop");
    for (const t of ["Persian Hip-Hop", "iranian rap", "Farsi Rap", "persian rap"]) expect(normalizeTag(t)).toBe("persian rap");
    expect(normalizeTag("Iranian")).toBe("persian");
    expect(normalizeTag("Melancholy")).toBe("melancholic");
  });

  it("sorts tags into genre, scene, mood and era, and drops what isn't about the music", () => {
    expect(kindOf("persian rap")).toBe("genre");
    expect(kindOf("trip hop")).toBe("genre");
    expect(kindOf("underground persian rap")).toBe("genre");
    expect(kindOf("persian")).toBe("scene");
    expect(kindOf("bristol")).toBe("scene");
    expect(kindOf("dark")).toBe("mood");
    expect(kindOf("90s")).toBe("era");
    expect(kindOf("1990s")).toBe("era");
    for (const junk of ["seen live", "favorites", "2019", "awesome", "female vocalists", "something random"]) expect(kindOf(junk)).toBeNull();
    expect(kindOf("portishead", "Portishead")).toBeNull();
  });

  it("knows subgenres: persian rap → rap → hip hop", () => {
    expect(parentGenre("persian rap")).toBe("rap");
    expect(ancestors("persian rap")).toEqual(["rap", "hip hop"]);
    expect(ancestors("underground persian rap")).toEqual(["persian rap", "rap", "hip hop"]);
    expect(ancestors("trip hop")).toEqual(["electronic"]);
    expect(ancestors("hip hop")).toEqual([]);
  });
});

describe("interpreting a lookup", () => {
  it("weighs tags by votes, keeps one per tag and source, and adds the scene or mood in a genre's name", () => {
    const tags = interpret([
      { name: "Persian Hip-Hop", count: 100, source: "lastfm" },
      { name: "iranian rap", count: 60, source: "lastfm" },
      { name: "Dark", count: 40, source: "lastfm" },
      { name: "seen live", count: 90, source: "lastfm" },
      { name: "dark trap", count: 30, source: "lastfm" },
      { name: "hip hop", count: 3, source: "musicbrainz", genre: true },
    ]);
    const get = (tag: string, source = "lastfm") => tags.find((t) => t.tag === tag && t.source === source);
    expect(get("persian rap")).toMatchObject({ kind: "genre", weight: 1 });
    expect(tags.filter((t) => t.tag === "persian rap")).toHaveLength(1);
    expect(get("persian")).toMatchObject({ kind: "scene", weight: 0.8 });
    expect(get("dark")).toMatchObject({ kind: "mood", weight: 0.4 });
    expect(get("dark trap")).toMatchObject({ kind: "genre", weight: 0.3 });
    expect(get("hip hop", "musicbrainz")).toMatchObject({ kind: "genre", weight: 1 });
    expect(tags.some((t) => t.tag === "seen live")).toBe(false);
    expect(tags.map((t) => t.weight)).toEqual([...tags.map((t) => t.weight)].sort((a, b) => b - a));
  });

  it("MusicBrainz's genre list counts as genres even for unusual names; faint tags are left out", () => {
    const one = interpret([
      { name: "trip hop", count: 20, source: "musicbrainz", genre: true },
      { name: "techno", count: 1, source: "musicbrainz", genre: true },
      { name: "club", count: 1, source: "musicbrainz" },
      { name: "downtempo", count: 7, source: "musicbrainz", genre: true },
    ]);
    expect(one.map((t) => t.tag)).toEqual(["trip hop", "downtempo"]); // one vote of twenty isn't the artist
    const tags = interpret([
      { name: "neue deutsche härte", count: 2, source: "musicbrainz", genre: true },
      { name: "rock", count: 1, source: "lastfm" },
      { name: "pop", count: 100, source: "lastfm" },
    ]);
    expect(tags.find((t) => t.tag === "neue deutsche härte")?.kind).toBe("genre");
    expect(tags.some((t) => t.tag === "rock")).toBe(false);
  });

  it("knows Persian from the script, and from the country", () => {
    expect(inferredFromName("هیچکس")).toEqual([{ tag: "persian", kind: "scene", source: "inferred", weight: 0.7 }]);
    expect(inferredFromName("Hichkas")).toEqual([]);
    expect(inferredFromName("عمرو دياب")).toEqual([]); // Arabic, not Persian
    expect(inferredFromCountry("IR")[0].tag).toBe("persian");
    expect(inferredFromCountry("GB")).toEqual([]);
  });

  it("labels read naturally", () => {
    expect(tagLabel("persian rap")).toBe("Persian rap");
    expect(tagLabel("r&b")).toBe("R&B");
  });
});
