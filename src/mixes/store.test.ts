import { describe, expect, it, vi } from "vitest";
import { buildProfile, type TrackSignals } from "../recommendations/profile";
import type { Recommendations } from "../recommendations/engine";
import type { SourceTrack } from "../sources/types";
import { createMixesStore, isRecent, type MixInputs, type SavedMixes } from "./store";
import { createRecentlyPlayed } from "../home/recentlyPlayed";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const sig = (artist: string, title: string, plays: number, recentPlays = 0): TrackSignals => ({
  track: { source: "youtube", sourceId: `${artist}-${title}`, title, artistName: artist, albumTitle: null, durationMs: null, artworkUrl: null } as TrackSignals["track"],
  plays, totalPlays: plays, completedPlays: plays, avgCompletion: 1, recentPlays, skips: 0, lastSkippedAt: null, favorite: false, playlistAdds: 0, importedAdds: 0,
});
const song = (artist: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: `${artist}-${title}`, title, artist, album: null, durationMs: null, artworkUrl: null, sourceUrl: null,
});
const NEW = Array.from({ length: 12 }, (_, i) => [song(`New ${i}`, "a"), song(`New ${i}`, "b")]).flat();
const recs = {
  generatedAt: 1, recommended: [], becauseYouListen: null, moreLikeThis: null, discover: NEW, rediscover: [],
  newReleases: {
    fromYourArtists: [
      { id: "rel-1", title: "New one", kind: "Single", year: "2026", artworkUrl: null, artist: "Portishead" },
      { id: "rel-2", title: "Another", kind: "Album", year: "2026", artworkUrl: null, artist: "Massive Attack" },
    ],
    albums: [], singles: [], trending: [],
  },
  shown: {},
} as Recommendations;

function setup(start: number) {
  let at = start;
  let saved: SavedMixes | null = null;
  const inputs: MixInputs = {
    profile: buildProfile(["Portishead", "Massive Attack"].flatMap((a) => Array.from({ length: 6 }, (_, i) => sig(a, `t${i}`, 10, 3)))),
    recs, genreOf: null, liked: [], followedReleases: [],
  };
  const deps = {
    loadSaved: vi.fn(async () => saved),
    save: vi.fn(async (s: SavedMixes) => void (saved = s)),
    inputs: vi.fn(async () => inputs),
    similar: vi.fn(async (t: SourceTrack) => [song(`Like ${t.artist}`, "x"), song(`Like ${t.artist}`, "y")]),
    release: vi.fn(async (id: string) => [song(id === "rel-1" ? "Portishead" : "Massive Attack", `${id}-1`), song(id === "rel-1" ? "Portishead" : "Massive Attack", `${id}-2`)]),
    popularBy: vi.fn(async () => [] as SourceTrack[]),
    now: () => at,
  };
  return { store: createMixesStore(deps), deps, later: (ms: number) => (at += ms), saved: () => saved };
}

const HOUR = 60 * 60 * 1000;
const WEDNESDAY = new Date(2026, 10, 4, 15).getTime();

describe("mixes made for you", () => {
  it("are made when missing, and saved: Daily Mixes, Discover Weekly, Release Radar, On Repeat", async () => {
    const { store, saved } = setup(WEDNESDAY);
    await store.update();
    const ids = store.getState().mixes.map((m) => m.id);
    expect(ids).toEqual(["daily-1", "daily-2", "discover-weekly", "release-radar", "on-repeat"]);
    expect(store.getState().mixes.slice(0, 2).map((m) => m.title).sort()).toEqual(["Massive Attack Mix", "Portishead Mix"]);
    expect(store.getState().mixes.find((m) => m.id === "release-radar")!.tracks.map((t) => t.title)).toEqual(["rel-1-1", "rel-1-2", "rel-2-1", "rel-2-2"]);
    expect(saved()!.mixes).toHaveLength(5);
    expect(saved()!.lastDiscover.length).toBeGreaterThan(0);
  });

  it("stay as they are until they're due: Daily Mixes the next day, Discover Weekly on Monday", async () => {
    const { store, deps, later } = setup(WEDNESDAY);
    await store.update();
    const weekly = store.getState().mixes.find((m) => m.id === "discover-weekly")!;
    deps.similar.mockClear();
    await store.update();
    expect(deps.similar).not.toHaveBeenCalled(); // nothing due

    later(14 * HOUR); // Thursday 5 in the morning
    await store.update();
    expect(deps.similar).toHaveBeenCalled(); // Daily Mixes made again (their radios)
    expect(store.getState().mixes.find((m) => m.id === "discover-weekly")).toEqual(weekly);
  });

  it("wait for recommendations: nothing is made without them", async () => {
    const { store, deps } = setup(WEDNESDAY);
    deps.inputs.mockResolvedValue(null as unknown as MixInputs);
    await store.update();
    expect(store.getState().mixes).toEqual([]);
    expect(deps.save).not.toHaveBeenCalled();
  });
});

describe("played lately", () => {
  it("most recent first, each once; nothing recorded where it's off", async () => {
    let at = 1;
    let saved: unknown = null;
    const recent = createRecentlyPlayed({ loadSaved: async () => saved, save: async (s) => void (saved = s), now: () => at++ });
    await recent.played({ kind: "mix", id: "daily-1", title: "Daily Mix 1", artworkUrls: ["a", "b", "c", "d", "e"] });
    await recent.played({ kind: "artist", id: "UCp", title: "Portishead", artworkUrls: [] });
    await recent.played({ kind: "mix", id: "daily-1", title: "Daily Mix 1", artworkUrls: [] });
    expect(recent.getState().map((i) => i.id)).toEqual(["daily-1", "UCp"]);
    expect((saved as unknown[]).length).toBe(2);

    const off = createRecentlyPlayed({ loadSaved: async () => [], save: vi.fn(), enabled: false });
    await off.played({ kind: "favorites", id: "favorites", title: "Favorites", artworkUrls: [] });
    expect(off.getState()).toEqual([]);
  });
});

describe("Release Radar's releases", () => {
  it("are from this year (last year's too in January and February); without a year, found lately", () => {
    const at = new Date(2026, 10, 4).getTime();
    expect(isRecent({ year: "2026", foundAt: 0 }, at)).toBe(true);
    expect(isRecent({ year: "2009", foundAt: at }, at)).toBe(false); // an old single found when following again
    expect(isRecent({ year: "2025", foundAt: at }, at)).toBe(false);
    expect(isRecent({ year: "2025", foundAt: 0 }, new Date(2026, 0, 20).getTime())).toBe(true);
    expect(isRecent({ year: null, foundAt: at - 1000 }, at)).toBe(true);
    expect(isRecent({ year: null, foundAt: 0 }, at)).toBe(false);
  });
});
