import { describe, expect, it } from "vitest";
import { buildProfile, trackKey, type TrackSignals } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";
import {
  blend, dailyMix, discoverWeekly, genreMix, knownArtists, MIX, namesLine, nextDayAt, nextWeekdayAt, onRepeat, perArtist, planDailyMixes,
  releaseRadar, seededShuffle, spreadArtists,
} from "./build";

const NOW = new Date(2026, 10, 4, 15, 0).getTime(); // a Wednesday afternoon

const sig = (artist: string, title: string, plays: number, recentPlays = 0): TrackSignals => ({
  track: { source: "youtube", sourceId: `${artist}-${title}`, title, artistName: artist, albumTitle: null, durationMs: null, artworkUrl: null } as TrackSignals["track"],
  plays, totalPlays: plays, completedPlays: plays, avgCompletion: 1, recentPlays, skips: 0, lastSkippedAt: null, favorite: false, playlistAdds: 0, importedAdds: 0,
});
const song = (artist: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: `${artist}-${title}`, title, artist, album: null, durationMs: null, artworkUrl: null, sourceUrl: null,
});
const songs = (artist: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => song(artist, `s${from + i}`));

/** Trip hop: Portishead, Massive Attack; jazz: Miles Davis, Coltrane. */
const GENRES: Record<string, string> = { Portishead: "trip hop", "Massive Attack": "trip hop", "Miles Davis": "jazz", Coltrane: "jazz" };
const genreOf = (a: string) => GENRES[a] ?? null;
const profile = buildProfile([
  ...["Portishead", "Massive Attack"].flatMap((a) => Array.from({ length: 5 }, (_, i) => sig(a, `t${i}`, 10, 3))),
  ...["Miles Davis", "Coltrane"].flatMap((a) => Array.from({ length: 4 }, (_, i) => sig(a, `j${i}`, 4))),
]);

describe("when mixes are made again", () => {
  it("daily at 4 in the morning; weekly on the day, at 4", () => {
    expect(new Date(nextDayAt(NOW)).toString()).toBe(new Date(2026, 10, 5, 4).toString());
    expect(new Date(nextWeekdayAt(NOW, 1)).toString()).toBe(new Date(2026, 10, 9, 4).toString()); // Monday
    expect(new Date(nextWeekdayAt(NOW, 5)).toString()).toBe(new Date(2026, 10, 6, 4).toString()); // Friday
    expect(new Date(nextWeekdayAt(new Date(2026, 10, 9, 5).getTime(), 1)).toString()).toBe(new Date(2026, 10, 16, 4).toString());
  });
});

describe("song order helpers", () => {
  it("a seeded shuffle is the same for the same seed", () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    expect(seededShuffle(items, 7)).toEqual(seededShuffle(items, 7));
    expect(seededShuffle(items, 7)).not.toEqual(items);
    expect([...seededShuffle(items, 7)].sort((a, b) => a - b)).toEqual(items);
  });

  it("two of yours, then a new one; at most n per artist; one artist's songs apart", () => {
    const mixed = blend(songs("Own", 4), songs("New", 2), 10);
    expect(mixed.map((t) => t.artist)).toEqual(["Own", "Own", "New", "Own", "Own", "New"]);
    expect(perArtist([...songs("A", 3), ...songs("B", 1)], 2).map((t) => t.artist)).toEqual(["A", "A", "B"]);
    expect(spreadArtists([...songs("A", 2), ...songs("B", 2)]).map((t) => t.artist)).toEqual(["A", "B", "A", "B"]);
    expect(namesLine(["A", "B", "C", "D"])).toBe("A, B, C and more");
    expect(namesLine(["A", "B"])).toBe("A and B");
  });
});

describe("Daily Mixes", () => {
  it("are your music by genre, the genre you play most first, each naming its artists", () => {
    const plans = planDailyMixes(profile, genreOf);
    expect(plans.map((p) => [p.around, p.by])).toEqual([["trip hop", "genre"], ["jazz", "genre"]]);
    expect(plans[0].artists.sort()).toEqual(["Massive Attack", "Portishead"]);
    expect(plans[0].own).toHaveLength(10);
  });

  it("without genres, they're made around your top artists", () => {
    const plans = planDailyMixes(profile, null);
    expect(plans[0].by).toBe("artist");
    expect(plans.map((p) => p.around)).toContain("Portishead");
  });

  it("mix your songs with new ones by artists you don't know, and stay the same all day", () => {
    const plan = planDailyMixes(profile, genreOf)[0];
    const fresh = [...songs("Tricky", 3), ...songs("Portishead", 2, 50), ...songs("Morcheeba", 2)];
    const mix = dailyMix(1, plan, fresh, knownArtists(profile), (t) => t.replace(/^\w/, (c) => c.toUpperCase()), NOW);
    expect(mix.title).toBe("Daily Mix 1");
    expect(mix.description).toMatch(/^Trip hop · /);
    const artists = mix.tracks.map((t) => t.artist);
    expect(artists.filter((a) => a === "Tricky")).toHaveLength(MIX.perArtist);
    expect(artists).toContain("Morcheeba");
    expect(mix.tracks.filter((t) => t.artist === "Portishead" && t.title.startsWith("s"))).toHaveLength(0); // "new" songs of a known artist: not new
    expect(dailyMix(1, plan, fresh, knownArtists(profile), (t) => t, NOW + 60_000).tracks).toEqual(mix.tracks);
    expect(mix.validUntil).toBe(nextDayAt(NOW));
  });
});

describe("Discover Weekly", () => {
  it("is artists new to you, two songs each at most, none from last week; not made from too little", () => {
    const candidates = [...songs("Portishead", 3, 90), ...Array.from({ length: 8 }, (_, i) => songs(`New ${i}`, 3)).flat()];
    const lastWeek = new Set([trackKey(song("New 0", "s0"))]);
    const mix = discoverWeekly(candidates, knownArtists(profile), lastWeek, NOW)!;
    expect(mix.tracks.some((t) => t.artist === "Portishead")).toBe(false);
    expect(mix.tracks.some((t) => trackKey(t) === trackKey(song("New 0", "s0")))).toBe(false);
    expect(mix.tracks.filter((t) => t.artist === "New 1")).toHaveLength(2);
    expect(mix.validUntil).toBe(nextWeekdayAt(NOW, 1));
    expect(discoverWeekly(songs("New 0", 5), knownArtists(profile), new Set(), NOW)).toBeNull();
  });
});

describe("Release Radar, On Repeat and genre mixes", () => {
  it("Release Radar: two songs of each new release, renewed on Fridays", () => {
    const mix = releaseRadar([
      { artist: "Portishead", kind: "Album", tracks: songs("Portishead", 10, 200), followed: true },
      { artist: "Tricky", kind: "Single", tracks: songs("Tricky", 1), followed: false },
    ], NOW)!;
    expect(mix.tracks.map((t) => t.artist)).toEqual(["Portishead", "Portishead", "Tricky"]);
    expect(mix.validUntil).toBe(nextWeekdayAt(NOW, 5));
    expect(releaseRadar([], NOW)).toBeNull();
  });

  it("On Repeat: what you played most in the last 30 days", () => {
    const mix = onRepeat(profile, NOW)!;
    expect(mix.tracks).toHaveLength(10);
    expect(mix.tracks.every((t) => t.artist === "Portishead" || t.artist === "Massive Attack")).toBe(true);
    expect(onRepeat(buildProfile([sig("A", "a", 3, 3)]), NOW)).toBeNull();
  });

  it("a genre mix: its popular songs, with some of yours", () => {
    const mix = genreMix("trip hop", "Trip hop", [...songs("Tricky", 4), ...songs("Lamb", 4), ...songs("Zero 7", 4)], songs("Portishead", 3), NOW)!;
    expect(mix.id).toBe("genre-trip-hop");
    expect(mix.title).toBe("Trip hop Mix");
    expect(mix.tracks.filter((t) => t.artist === "Portishead")).toHaveLength(3);
    expect(mix.tracks.filter((t) => t.artist === "Tricky")).toHaveLength(3);
  });
});
