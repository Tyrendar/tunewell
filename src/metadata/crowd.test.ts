import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources/types";
import { createCrowd, PER_SEED, sameSong, SEARCHES_PER_ROUND } from "./crowd";

const song = (title: string, artist: string, id = title): SourceTrack => ({
  source: "youtube", sourceId: id, title, artist, album: null, durationMs: 1, artworkUrl: null, sourceUrl: null,
});

function setup(options: { key?: string | null; similar?: Record<string, { artist: string; title: string; match: number }[]>; results?: (q: string) => SourceTrack[] } = {}) {
  const searches: string[] = [];
  let saved: unknown = {};
  const crowd = createCrowd({
    similar: async (artist, title) => ({ tracks: options.similar?.[`${artist}|${title}`] ?? [] }),
    search: async (q) => {
      searches.push(q);
      return options.results?.(q) ?? [];
    },
    lastfmKey: () => (options.key === undefined ? "k".repeat(32) : options.key),
    load: async () => saved,
    save: async (v) => void (saved = JSON.parse(JSON.stringify(v))),
  });
  return { crowd, searches, saved: () => saved };
}

describe("songs listeners also play", () => {
  it("finds each on the source (by the artist, title without extras) and keeps what was found", async () => {
    const { crowd, searches } = setup({
      similar: { "Portishead|Roads": [{ artist: "Massive Attack", title: "Teardrop", match: 1 }, { artist: "Portishead", title: "Glory Box", match: 1 }] },
      results: (q) => (q.startsWith("Massive") ? [song("Teardrop (cover)", "Someone Else", "x"), song("Teardrop (Official Video)", "Massive Attack", "ma")] : []),
    });
    const first = await crowd.songsLike([song("Roads", "Portishead")]);
    expect(first).toEqual([{ seed: song("Roads", "Portishead"), tracks: [song("Teardrop (Official Video)", "Massive Attack", "ma")] }]);
    expect(searches).toEqual(["Massive Attack Teardrop"]); // the seed's own artist isn't "also played"
    await crowd.songsLike([song("Roads", "Portishead")]);
    expect(searches).toHaveLength(1); // found once, kept
  });

  it("a song not found isn't searched for again; only a few searches per round", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ artist: `A${i}`, title: `T${i}`, match: 1 }));
    const seeds = Array.from({ length: 6 }, (_, i) => song(`S${i}`, "Me"));
    const similar = Object.fromEntries(seeds.map((s) => [`Me|${s.title}`, many]));
    const { crowd, searches } = setup({ similar });
    await crowd.songsLike(seeds);
    expect(searches.length).toBe(Math.min(SEARCHES_PER_ROUND, PER_SEED)); // the same few for every seed
    await crowd.songsLike(seeds);
    expect(searches.length).toBe(PER_SEED); // not found: not searched again
  });

  it("without a Last.fm key: nothing asked", async () => {
    const { crowd, searches } = setup({ key: null, similar: { "Portishead|Roads": [{ artist: "X", title: "Y", match: 1 }] } });
    expect(await crowd.songsLike([song("Roads", "Portishead")])).toEqual([]);
    expect(searches).toEqual([]);
  });

  it("knows the same song when it sees it", () => {
    expect(sameSong(song("Roads (Live at Roseland)", "Portishead"), "Portishead", "Roads")).toBe(true);
    expect(sameSong(song("Roads", "Someone"), "Portishead", "Roads")).toBe(false);
    expect(sameSong(song("Road Trip", "Portishead"), "Portishead", "Roads")).toBe(false);
  });
});
