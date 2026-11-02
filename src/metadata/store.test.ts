import { describe, expect, it } from "vitest";
import type { Tag } from "./tags";
import { createMetadataStore, effectiveTags, styleOf, type ArtistMeta } from "./store";

const tag = (t: string, kind: Tag["kind"], weight: number, source = "lastfm"): Tag => ({ tag: t, kind, weight, source });
const artist = (key: string, tags: Tag[], extra: Partial<ArtistMeta> = {}): ArtistMeta => ({
  key, name: key, mbid: null, sameAs: null, country: null, fetchedAt: 1, tags, similar: [], ...extra,
});
const byKey = (...list: ArtistMeta[]) => new Map(list.map((a) => [a.key, a]));

describe("an artist's tags", () => {
  it("combine sources: strongest weight wins, and you can see where each came from", () => {
    const all = byKey(artist("hichkas", [tag("persian rap", "genre", 0.9), tag("persian rap", "genre", 0.6, "musicbrainz"), tag("dark", "mood", 0.5)]));
    const tags = effectiveTags("hichkas", "Hichkas", all);
    expect(tags[0]).toEqual({ tag: "persian rap", kind: "genre", weight: 0.9, from: ["lastfm", "musicbrainz"] });
    expect(styleOf(tags)).toBe("Dark · Persian rap");
  });

  it("your corrections win: added always applies, removed never does", () => {
    const all = byKey(artist("x", [tag("pop", "genre", 1), tag("pop", "genre", 0, "user"), tag("dark", "mood", 1, "user")]));
    const tags = effectiveTags("x", "X", all);
    expect(tags.map((t) => t.tag)).toEqual(["dark"]);
    expect(tags[0].from).toEqual(["you"]);
  });

  it("a name in Persian script, or an Iranian artist, is Persian without any tags", () => {
    expect(effectiveTags("هیچکس", "هیچکس", new Map()).map((t) => t.tag)).toEqual(["persian"]);
    expect(effectiveTags("y", "Y", byKey(artist("y", [], { country: "IR" })))[0]).toMatchObject({ tag: "persian", kind: "scene" });
  });

  it("an artist without genres borrows them from similar artists, in proportion to how similar", () => {
    const all = byKey(
      artist("new", [], { similar: [{ key: "a", name: "A", match: 1 }, { key: "b", name: "B", match: 0.5 }, { key: "unknown", name: "U", match: 1 }] }),
      artist("a", [tag("persian rap", "genre", 1), tag("dark", "mood", 0.8)]),
      artist("b", [tag("persian rap", "genre", 1), tag("persian trap", "genre", 1)]),
    );
    const tags = effectiveTags("new", "New", all);
    const rap = tags.find((t) => t.tag === "persian rap")!;
    expect(rap.from).toEqual(["similar"]);
    expect(rap.weight).toBeCloseTo(0.6); // all the known similar artists agree: 0.6 of full
    expect(tags.find((t) => t.tag === "persian trap")!.weight).toBeCloseTo(0.2); // only B, half as similar
    expect(styleOf(tags)).toBe("Dark · Persian rap"); // their mood comes along
  });

  it("an artist with genres of its own borrows nothing", () => {
    const all = byKey(artist("own", [tag("rock", "genre", 1)], { similar: [{ key: "a", name: "A", match: 1 }] }), artist("a", [tag("jazz", "genre", 1)]));
    expect(effectiveTags("own", "Own", all).map((t) => t.tag)).toEqual(["rock"]);
  });

  it("one artist under two spellings shares what's known", () => {
    const all = byKey(artist("hichkas", [tag("persian rap", "genre", 1)]), artist("هیچکس", [], { sameAs: "hichkas" }));
    expect(effectiveTags("هیچکس", "هیچکس", all).map((t) => t.tag)).toContain("persian rap");
  });

  it("the style names the most specific strong genre, not its parent", () => {
    expect(styleOf([{ tag: "hip hop", kind: "genre", weight: 1, from: [] }, { tag: "persian rap", kind: "genre", weight: 0.8, from: [] }])).toBe("Persian rap");
    expect(styleOf([{ tag: "hip hop", kind: "genre", weight: 1, from: [] }, { tag: "persian rap", kind: "genre", weight: 0.2, from: [] }])).toBe("Hip hop");
    expect(styleOf([])).toBeNull();
  });
});

describe("corrections", () => {
  it("are saved under the artist's key, with a kind worked out from the tag, then shown", async () => {
    const saved: unknown[] = [];
    let list: ArtistMeta[] = [];
    const store = createMetadataStore({
      artists: async () => list,
      userTag: async (...args) => {
        saved.push(args);
        list = [artist("hichkas", [tag("dark", "mood", 1, "user")], { name: "Hichkas" })];
      },
    });
    await store.correct("Hichkas", "Dark", true);
    expect(saved).toEqual([["hichkas", "Hichkas", "dark", "mood", true]]);
    expect(store.tagsOf("Hichkas").map((t) => t.tag)).toEqual(["dark"]);
    await store.correct("Hichkas", "Persian Hip-Hop", true);
    expect(saved[1]).toEqual(["hichkas", "Hichkas", "persian rap", "genre", true]);
    await expect(store.correct("Hichkas", "  ", true)).rejects.toThrow();
  });
});
