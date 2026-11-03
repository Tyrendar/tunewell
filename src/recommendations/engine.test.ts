import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import type { ArtistPage, DiscoverFeed, Release, SourceTrack } from "../sources/types";
import { calibrate, genreOverlap, madeForAnotherMoment, MIX, recommend, type LearnedRanking, type MusicInfo, type RecContext, type RecSource } from "./engine";
import { artistKey, buildProfile, trackKey, type TrackSignals } from "./profile";

const NOW = new Date(2026, 9, 8, 12).getTime();
const DAY = 86_400_000;
const song = (id: string, artist: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: `Song ${id}`, artist, album: null, durationMs: 200_000, artworkUrl: null, sourceUrl: null,
  artistRefs: [{ name: artist, id: null }],
});
const songs = (prefix: string, artist: string, n: number) => Array.from({ length: n }, (_, i) => song(`${prefix}${i + 1}`, artist));
const release = (id: string, title: string, kind: string, year: string, artist = ""): Release => ({
  id, title, kind, year, artworkUrl: null, artistRefs: artist ? [{ name: artist, id: null }] : [],
});

// A small music world: who's similar to whom, and their popular songs.
const PAGES: Record<string, Omit<ArtistPage, "id" | "name" | "description" | "artworkUrl" | "appearsOn">> = {
  Radiohead: {
    popular: songs("rh", "Radiohead", 10),
    related: [{ id: "TY", name: "Thom Yorke", artworkUrl: null }, { id: "PH", name: "Portishead", artworkUrl: null }, { id: "AFP", name: "Atoms For Peace", artworkUrl: null }],
    albums: [release("A26", "New Album", "Album", "2026"), release("A19", "Old Album", "Album", "2019")],
    singles: [release("S25", "Last Year Single", "Single", "2025")],
  },
  Portishead: { popular: songs("ph", "Portishead", 6), related: [{ id: "MA", name: "Massive Attack", artworkUrl: null }, { id: "TY", name: "Thom Yorke", artworkUrl: null }], albums: [], singles: [] },
  "Thom Yorke": { popular: songs("ty", "Thom Yorke", 5), related: [{ id: "AFP", name: "Atoms For Peace", artworkUrl: null }, { id: "BU", name: "Burial", artworkUrl: null }], albums: [], singles: [] },
  "Atoms For Peace": { popular: songs("af", "Atoms For Peace", 5), related: [{ id: "BU", name: "Burial", artworkUrl: null }, { id: "FT", name: "Four Tet", artworkUrl: null }], albums: [], singles: [] },
  "Massive Attack": { popular: songs("ma", "Massive Attack", 5), related: [{ id: "BU", name: "Burial", artworkUrl: null }], albums: [], singles: [] },
  Burial: { popular: songs("bu", "Burial", 3), related: [], albums: [], singles: [] },
  "Four Tet": { popular: songs("ft", "Four Tet", 3), related: [], albums: [], singles: [] },
};
const BY_ID: Record<string, string> = { TY: "Thom Yorke", PH: "Portishead", AFP: "Atoms For Peace", MA: "Massive Attack", BU: "Burial", FT: "Four Tet" };

function world(options: { failArtists?: string[]; offline?: boolean } = {}) {
  const calls: string[] = [];
  const source: RecSource = {
    async artist(ref) {
      const name = ref.id ? BY_ID[ref.id] : ref.name;
      calls.push(`artist ${name}`);
      if (options.offline || options.failArtists?.includes(name)) throw new Error("network");
      return { id: ref.id ?? name, name, description: null, artworkUrl: null, appearsOn: [], ...(PAGES[name] ?? { popular: [], related: [], albums: [], singles: [] }) };
    },
    async similar(t) {
      calls.push(`similar ${t.sourceId}`);
      if (options.offline) throw new Error("network");
      return [song("rh9", "Radiohead"), ...songs("ty", "Thom Yorke", 2), song("x1", "Unknown Artist"), song("an9", "Annoying Band")];
    },
    async discover(): Promise<DiscoverFeed> {
      calls.push("discover");
      if (options.offline) throw new Error("network");
      return {
        newReleases: [release("N1", "Fresh Album", "Album", "2026", "Someone New"), release("N2", "Radiohead Single", "Single", "2026", "Radiohead"), release("N3", "Annoying Single", "Single", "2026", "Annoying Band"),
          release("A26", "New Album", "Album", "2026", "Radiohead")], // also on the artist's page: listed once
        trending: [song("tr1", "Trendy Person"), song("an1", "Annoying Band")],
        topSongs: [song("top1", "Chart Topper")],
      };
    },
  };
  return { source, calls };
}

const sig = (t: SourceTrack, patch: Partial<TrackSignals>): TrackSignals => ({
  track: { source: t.source, sourceId: t.sourceId, title: t.title, artistName: t.artist, lastPlayedAt: NOW - DAY } as LibraryTrack,
  plays: 0, totalPlays: 0, completedPlays: 0, avgCompletion: 0.9, recentPlays: 0, skips: 0, lastSkippedAt: null,
  favorite: false, playlistAdds: 0, importedAdds: 0, ...patch,
});

const PROFILE = buildProfile([
  { ...sig(song("rh1", "Radiohead"), { plays: 30, totalPlays: 30, recentPlays: 10 }), track: { ...sig(song("rh1", "Radiohead"), {}).track, lastPlayedAt: NOW - 3_600_000 } }, // played constantly, and just now
  sig(song("rh2", "Radiohead"), { plays: 6, totalPlays: 6, favorite: true }),
  { ...sig(song("rh3", "Radiohead"), { plays: 5, totalPlays: 5, favorite: true }), track: { ...sig(song("rh3", "Radiohead"), {}).track, lastPlayedAt: NOW - 45 * DAY } },
  sig(song("ph1", "Portishead"), { plays: 4, totalPlays: 4 }),
  sig(song("an1", "Annoying Band"), { skips: 4 }),
  sig(song("an2", "Annoying Band"), { plays: 1, totalPlays: 1, skips: 3 }),
]);
const familiar = new Set(["radiohead", "portishead"]);
const adjacent = new Set(["thom yorke", "atoms for peace", "massive attack"]);
const poolOf = (t: SourceTrack) => {
  const a = artistKey(t.artist ?? "");
  return familiar.has(a) ? "familiar" : adjacent.has(a) ? "adjacent" : "explore";
};
const fixed = () => 0.5;

describe("recommendations", () => {
  it("Recommended for you mixes about 70% familiar, 20% adjacent, 10% exploration", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    expect(recs.recommended).toHaveLength(MIX.familiar + MIX.adjacent + MIX.explore);
    const counts = { familiar: 0, adjacent: 0, explore: 0 };
    recs.recommended.forEach((t) => counts[poolOf(t)]++);
    // A listener with only two artists: familiar is still the majority, and every pool appears.
    expect(counts.familiar).toBeGreaterThan(counts.adjacent + counts.explore);
    expect(counts.adjacent).toBeGreaterThanOrEqual(3);
    expect(counts.explore).toBeGreaterThanOrEqual(1);
  });

  it("with a realistically sized library the mix is exactly 14 familiar, 4 adjacent, 2 exploration", async () => {
    // Seven artists the person listens to, each with similar artists, each of those with their own.
    const name = (k: string) => `Artist ${k}`;
    const page = (k: string, related: string[]): ArtistPage => ({
      id: k, name: name(k), description: null, artworkUrl: null, appearsOn: [], albums: [], singles: [],
      popular: songs(`${k}-`, name(k), 10),
      related: related.map((r) => ({ id: r, name: name(r), artworkUrl: null })),
    });
    const mine = ["m1", "m2", "m3", "m4", "m5", "m6", "m7"];
    const pages = new Map<string, ArtistPage>();
    mine.forEach((m, i) => pages.set(name(m), page(m, [`s${i}`, `s${(i + 1) % 7}`])));
    for (let i = 0; i < 7; i++) pages.set(name(`s${i}`), page(`s${i}`, [`e${i}`, `e${(i + 3) % 7}`]));
    for (let i = 0; i < 7; i++) pages.set(name(`e${i}`), page(`e${i}`, []));
    const source: RecSource = {
      artist: async (ref) => pages.get(ref.id ? name(ref.id) : ref.name)!,
      similar: async () => [],
      discover: async () => ({ newReleases: [], trending: [], topSongs: [] }),
    };
    const profile = buildProfile(mine.map((m, i) => sig(song(`${m}-1`, name(m)), { plays: 10 - i, totalPlays: 10 - i })));
    const recs = await recommend(profile, source, {}, NOW, fixed);
    const pool = (t: SourceTrack) => (t.artist!.includes(" m") ? "familiar" : t.artist!.includes(" s") ? "adjacent" : "explore");
    const counts = { familiar: 0, adjacent: 0, explore: 0 };
    recs.recommended.forEach((t) => counts[pool(t)]++);
    expect(counts).toEqual({ familiar: 14, adjacent: 4, explore: 2 });
  });

  it("never recommends disliked artists, skipped songs, or songs already played constantly", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    const all = [...recs.recommended, ...recs.discover, ...(recs.becauseYouListen?.tracks ?? []), ...(recs.moreLikeThis?.tracks ?? [])];
    expect(all.some((t) => t.artist === "Annoying Band")).toBe(false);
    expect(all.some((t) => t.sourceId === "rh1")).toBe(false);
    expect(recs.newReleases.trending.some((t) => t.artist === "Annoying Band")).toBe(false);
    expect(recs.newReleases.singles.some((r) => r.artist === "Annoying Band")).toBe(false);
  });

  it("picks have a reason: no chart or trending songs among them (those have their own section)", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    const personal = [...recs.recommended, ...(recs.moreLikeThis?.tracks ?? []), ...recs.discover, ...(recs.becauseYouListen?.tracks ?? [])];
    expect(personal.map((t) => t.sourceId)).not.toContain("tr1");
    expect(personal.map((t) => t.sourceId)).not.toContain("top1");
    expect(recs.newReleases.trending.map((t) => t.sourceId)).toContain("tr1");
  });

  it("a song suggested by several of your songs ranks above one suggested once", async () => {
    // Radios differ per seed: "shared" is on every one, "once" only on the first.
    const { source } = world();
    let n = 0;
    source.similar = async () => (n++ === 0 ? [song("once1", "Radiohead"), song("shared1", "Radiohead")] : [song("shared1", "Radiohead")]);
    const recs = await recommend(PROFILE, source, {}, NOW, fixed);
    // The first section filled from these radios ("More like this") takes the surer pick first.
    const order = [...(recs.moreLikeThis?.tracks ?? []), ...recs.recommended].map((t) => t.sourceId);
    expect(order).toContain("shared1");
    expect(order.indexOf("shared1")).toBeLessThan(order.includes("once1") ? order.indexOf("once1") : Infinity);
  });

  it("seeds: the latest song, then loved songs, at most two per artist; they change between sets", async () => {
    const loved = buildProfile([
      ...["a1", "a2", "a3", "a4"].map((id) => sig(song(id, "Same Artist"), { plays: 10, totalPlays: 10, favorite: true })),
      ...["b1", "c1", "d1", "e1", "f1", "g1", "h1"].map((id, i) => sig(song(id, `Artist ${i}`), { plays: 3, totalPlays: 3 })),
    ]);
    const seedsOf = async (r: number) => {
      const { source, calls } = world();
      let i = 0;
      await recommend(loved, source, {}, NOW, () => [r, 0.9, 0.1, 0.5, 0.3, 0.7][i++ % 6]);
      return calls.filter((c) => c.startsWith("similar ")).map((c) => c.slice(8));
    };
    const first = await seedsOf(0.05);
    expect(first).toHaveLength(6);
    expect(first.filter((id) => id.startsWith("a")).length).toBeLessThanOrEqual(2);
    expect(first.every((id) => loved.byKey.has(`youtube:${id}`))).toBe(true); // always songs you love
    expect(await seedsOf(0.95)).not.toEqual(first);
  });

  it("artists you follow lead the recommendations even before you've played them", async () => {
    const profile = buildProfile(PROFILE.tracks.map((t) => t.signals), { followed: ["Massive Attack"] });
    const { source, calls } = world();
    const recs = await recommend(profile, source, {}, NOW, fixed);
    expect(calls).toContain("artist Massive Attack");
    expect(recs.recommended.some((t) => t.artist === "Massive Attack")).toBe(true);
  });

  it("excluded songs shape nothing: not seeds, not recommended, and their artists not either", async () => {
    // A kids' playlist was left out: Baby Songs played a lot, and Thom Yorke once (but liked elsewhere too).
    const profile = buildProfile([
      ...[...PROFILE.tracks.map((t) => t.signals)],
      { ...sig(song("bs1", "Baby Songs"), { plays: 99, totalPlays: 99, recentPlays: 50 }), excluded: true,
        track: { ...sig(song("bs1", "Baby Songs"), {}).track, lastPlayedAt: NOW } },
      { ...sig(song("x1", "Unknown Artist"), { plays: 1, totalPlays: 1 }), excluded: true },
    ]);
    expect(profile.artists.map((a) => a.name)).not.toContain("Baby Songs");
    expect([...profile.excludedArtists]).toEqual(["baby songs", "unknown artist"]);
    const { source, calls } = world();
    const recs = await recommend(profile, source, {}, NOW, fixed);
    expect(calls).not.toContain("similar bs1"); // the most recent play, but excluded: not a seed
    expect(calls).not.toContain("artist Baby Songs");
    const all = [...recs.recommended, ...(recs.moreLikeThis?.tracks ?? []), ...recs.discover, ...recs.rediscover, ...recs.newReleases.trending];
    expect(all.map((t) => t.sourceId)).not.toContain("x1"); // from a radio, but excluded
    expect(all.some((t) => t.artist === "Unknown Artist" || t.artist === "Baby Songs")).toBe(false);
    expect(recs.moreLikeThis?.seed.sourceId).toBe("rh1");
  });

  it("few songs per artist (more only to fill the familiar share), and a song appears in one section at most", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    const max = (tracks: SourceTrack[]) => {
      const per = new Map<string, number>();
      tracks.forEach((t) => per.set(t.artist!, (per.get(t.artist!) ?? 0) + 1));
      return Math.max(0, ...per.values());
    };
    expect(max(recs.recommended)).toBeLessThanOrEqual(Math.ceil(MIX.familiar / 2)); // two familiar artists here
    expect(max(recs.recommended.filter((t) => poolOf(t) !== "familiar"))).toBeLessThanOrEqual(2);
    expect(max(recs.becauseYouListen!.tracks)).toBeLessThanOrEqual(2);
    expect(max(recs.moreLikeThis!.tracks)).toBeLessThanOrEqual(2);
    const keys = [...recs.recommended, ...(recs.becauseYouListen?.tracks ?? []), ...(recs.moreLikeThis?.tracks ?? []), ...recs.discover].map(trackKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("Because you listen to X: songs related to X, none by X", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    const b = recs.becauseYouListen!;
    expect(["Radiohead", "Portishead"]).toContain(b.artist);
    expect(b.tracks.length).toBeGreaterThan(0);
    expect(b.tracks.some((t) => t.artist === b.artist)).toBe(false);
  });

  it("More like this: from the radio of the most recently played song", async () => {
    const { source, calls } = world();
    const recs = await recommend(PROFILE, source, {}, NOW, fixed);
    expect(recs.moreLikeThis?.seed.sourceId).toBe("rh1"); // played most recently (and most)
    expect(calls).toContain("similar rh1");
    expect(recs.moreLikeThis!.tracks.length).toBeGreaterThan(0);
  });

  it("Discover is exploration only, one song per artist", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    expect(recs.discover.length).toBeGreaterThan(0);
    expect(recs.discover.every((t) => poolOf(t) === "explore")).toBe(true);
    expect(new Set(recs.discover.map((t) => t.artist)).size).toBe(recs.discover.length);
  });

  it("Rediscover: loved songs not played for a while (from your own listening only)", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    expect(recs.rediscover.map((t) => t.sourceId)).toEqual(["rh3"]);
  });

  it("new releases: your artists' recent ones newest first; singles and albums apart; your artists first", async () => {
    const recs = await recommend(PROFILE, world().source, {}, NOW, fixed);
    expect(recs.newReleases.fromYourArtists.map((r) => r.title)).toEqual(["New Album", "Last Year Single"]); // not the 2019 one
    expect(recs.newReleases.albums.map((r) => r.title)).toEqual(["Fresh Album"]); // "New Album" is already under your artists
    expect(recs.newReleases.singles.map((r) => r.title)).toEqual(["Radiohead Single"]);
  });

  it("doesn't keep recommending the same songs: shown often without a play, they're dropped", async () => {
    const first = await recommend(PROFILE, world().source, {}, NOW, fixed);
    let shown = first.shown;
    let latest = first;
    for (let day = 1; day <= 3; day++) {
      latest = await recommend(PROFILE, world().source, shown, NOW + day * DAY, fixed);
      shown = latest.shown;
    }
    const firstKeys = new Set(first.recommended.map(trackKey));
    const repeated = latest.recommended.filter((t) => firstKeys.has(trackKey(t)));
    expect(repeated.length).toBeLessThan(first.recommended.length / 2);
  });

  it("a song played after being recommended isn't held against it", async () => {
    const first = await recommend(PROFILE, world().source, {}, NOW, fixed);
    const picked = first.recommended.find((t) => poolOf(t) === "familiar" && !PROFILE.byKey.has(trackKey(t)))!;
    const played = buildProfile([
      ...PROFILE.tracks.map((t) => t.signals),
      { ...sig(picked, { plays: 1, totalPlays: 1 }), track: { ...sig(picked, {}).track, lastPlayedAt: NOW + DAY } },
    ]);
    const shownThreeTimes = { ...first.shown, [trackKey(picked)]: [NOW - 3, NOW - 2, NOW - 1] };
    const next = await recommend(played, world().source, shownThreeTimes, NOW + 2 * DAY, fixed);
    expect(next.recommended.map(trackKey)).toContain(trackKey(picked));
  });

  it("a failed request leaves its part empty; only when everything fails is it an error", async () => {
    const recs = await recommend(PROFILE, world({ failArtists: ["Portishead"] }).source, {}, NOW, fixed);
    expect(recs.recommended.length).toBeGreaterThan(10);
    await expect(recommend(PROFILE, world({ offline: true }).source, {}, NOW, fixed)).rejects.toThrow(/Couldn't reach/);
  });

  it("with no listening yet: no personal sections, but new releases and trending still come", async () => {
    const recs = await recommend(buildProfile([]), world().source, {}, NOW, fixed);
    expect([recs.becauseYouListen, recs.moreLikeThis, recs.rediscover]).toEqual([null, null, []]);
    expect(recs.newReleases.trending.length).toBeGreaterThan(0);
  });
});

describe("with music info (Android)", () => {
  const music = (overrides: Partial<MusicInfo> = {}): MusicInfo => ({
    similar: (name) => (name === "Radiohead" ? [{ name: "Burial", match: 1 }, { name: "Radiohead", match: 1 }] : []),
    preference: (name) => (name === "Burial" ? 0.9 : name === "Thom Yorke" ? 0 : null),
    likedTag: (name) => (name === "Burial" || name === "Massive Attack" ? "Electronic" : null),
    explore: () => ({
      deeper: { genre: "Trip hop", artists: ["Massive Attack"] },
      next: { genre: "Dubstep", near: "Trip hop", artists: ["Burial", "Radiohead"] },
    }),
    ...overrides,
  });

  it("without it, recommendations are made exactly as before (no reasons, no genre sections)", async () => {
    const { source } = world();
    const recs = await recommend(PROFILE, source, {}, NOW, () => 0.5);
    expect(recs.reasons).toBeUndefined();
    expect(recs.genreDeeper).toBeUndefined();
  });

  it("Last.fm's similar artists are explored too, and every song says why it's here", async () => {
    const { source, calls } = world();
    const recs = await recommend(PROFILE, source, {}, NOW, () => 0.5, music());
    expect(calls).toContain("artist Burial");
    const all = [...recs.recommended, ...recs.discover, ...(recs.becauseYouListen?.tracks ?? [])];
    const burial = all.find((t) => t.artist === "Burial");
    expect(burial).toBeDefined();
    expect(recs.reasons?.[trackKey(burial!)]).toMatch(/Electronic/);
    for (const t of recs.recommended) expect(recs.reasons?.[trackKey(t)]).toBeTruthy();
    const familiar = recs.recommended.find((t) => t.artist === "Radiohead");
    if (familiar) expect(recs.reasons?.[trackKey(familiar)]).toMatch(/Like “|You often play Radiohead/);
  });

  it("genre exploration: more of a genre you like, and the one next to it, with artists new to you only", async () => {
    const { source } = world();
    const recs = await recommend(PROFILE, source, {}, NOW, () => 0.5, music());
    expect(recs.genreDeeper?.genre).toBe("Trip hop");
    expect(recs.genreDeeper?.tracks.every((t) => t.artist === "Massive Attack")).toBe(true);
    expect(recs.reasons?.[trackKey(recs.genreDeeper!.tracks[0])]).toBe("More Trip hop · Electronic");
    expect(recs.genreNext?.tracks.some((t) => t.artist === "Radiohead")).toBe(false); // you know Radiohead
    const shownAgain = new Set([...recs.recommended, ...recs.discover].map(trackKey));
    expect(recs.genreDeeper!.tracks.some((t) => shownAgain.has(trackKey(t)))).toBe(false); // each song in one section
  });

  it("an artist in genres you avoid moves down; one in genres you like moves up", async () => {
    const { source } = world();
    const liked = await recommend(PROFILE, source, {}, NOW, () => 0.5, music({ preference: (n) => (n === "Thom Yorke" ? 1 : null) }));
    const avoided = await recommend(PROFILE, source, {}, NOW, () => 0.5, music({ preference: (n) => (n === "Thom Yorke" ? 0 : null) }));
    const rank = (r: typeof liked) => r.recommended.findIndex((t) => t.artist === "Thom Yorke");
    const at = (r: typeof liked) => (rank(r) < 0 ? Infinity : rank(r));
    expect(at(liked)).toBeLessThanOrEqual(at(avoided));
  });
});

describe("with what's been learned (Android)", () => {
  it("every song knows where it came from; without learning, nothing changes", async () => {
    const { source } = world();
    const plain = await recommend(PROFILE, source, {}, NOW, () => 0.5);
    expect(plain.origins).toBeUndefined();
    const learnedNothing: LearnedRanking = { weight: () => 1, mix: MIX };
    const same = await recommend(PROFILE, source, {}, NOW, () => 0.5, undefined, learnedNothing);
    expect(same.recommended.map(trackKey)).toEqual(plain.recommended.map(trackKey));
  });

  it("taking to new artists: more of them; a kind you skip moves down", async () => {
    const { source } = world();
    const isNew = (t: SourceTrack) => !["Radiohead", "Portishead"].includes(t.artist ?? "");
    const keen = await recommend(PROFILE, source, {}, NOW, () => 0.5, undefined, { weight: () => 1, mix: { familiar: 8, adjacent: 8, explore: 4 } });
    const wary = await recommend(PROFILE, source, {}, NOW, () => 0.5, undefined, { weight: () => 1, mix: { familiar: 18, adjacent: 2, explore: 0 } });
    expect(keen.recommended.filter(isNew).length).toBeGreaterThan(wary.recommended.filter(isNew).length);

    const noRadios = await recommend(PROFILE, source, {}, NOW, () => 0.5, undefined, { weight: (o) => (o === "radio" ? 0.5 : 1), mix: MIX });
    const radios = await recommend(PROFILE, source, {}, NOW, () => 0.5, undefined, { weight: (o) => (o === "radio" ? 1.6 : 1), mix: MIX });
    const firstRadio = (r: typeof radios) => r.recommended.findIndex((t) => r.origins?.[trackKey(t)] === "radio");
    const at = (n: number) => (n < 0 ? Infinity : n);
    expect(at(firstRadio(radios))).toBeLessThanOrEqual(at(firstRadio(noRadios)));
  });
});

describe("what listeners of your songs also play (music info)", () => {
  it("joins the candidates, says so, and is its own kind to learn from", async () => {
    const { source } = world();
    const crowdSong = song("cr1", "Crowd Favourite");
    const recs = await recommend(PROFILE, source, {}, NOW, () => 0.5, {
      similar: () => [],
      preference: () => null,
      likedTag: () => null,
      explore: () => ({ deeper: null, next: null }),
      crowd: async (seeds) => [{ seed: seeds[0], tracks: [crowdSong] }],
    });
    const all = [...recs.recommended, ...recs.discover, ...(recs.moreLikeThis?.tracks ?? []), ...(recs.becauseYouListen?.tracks ?? [])];
    expect(all.map(trackKey)).toContain(trackKey(crowdSong));
    expect(recs.origins?.[trackKey(crowdSong)]).toBe("crowd");
    expect(recs.reasons?.[trackKey(crowdSong)]).toMatch(/^Listeners of “.+” play it$/);
  });
});

describe("time of day (Android)", () => {
  const NIGHT = { part: "night" as const, weekend: false };
  const fitsNight = new Set(["portishead", "massive attack", "burial", "four tet", "thom yorke", "atoms for peace"]);
  const context = (lift: (t: SourceTrack) => number = (t) => (fitsNight.has(artistKey(t.artist ?? "")) ? 0.8 : -0.5)): RecContext => ({ moment: NIGHT, lift });
  const nightProfile = buildProfile([
    ...songs("rh", "Radiohead", 4).map((t) => sig(t, { plays: 8, totalPlays: 8 })),
    ...songs("ph", "Portishead", 4).map((t) => sig(t, { plays: 6, totalPlays: 6 })),
    ...songs("ma", "Massive Attack", 3).map((t) => sig(t, { plays: 2, totalPlays: 2 })),
    ...songs("bu", "Burial", 2).map((t) => sig(t, { plays: 2, totalPlays: 2 })),
  ]);

  it("without it, nothing changes: no moment, no shelf for it", async () => {
    const recs = await recommend(nightProfile, world().source, {}, NOW, fixed);
    expect(recs.moment).toBeUndefined();
    expect(recs.rightNow).toBeUndefined();
  });

  it("a shelf for this moment: your songs that fit it, and new ones every few; none that don't fit", async () => {
    const recs = await recommend(nightProfile, world().source, {}, NOW, fixed, undefined, undefined, context());
    expect(recs.moment).toEqual(NIGHT);
    const shelf = recs.rightNow!;
    expect(shelf.length).toBeGreaterThanOrEqual(6);
    expect(shelf.every((t) => fitsNight.has(artistKey(t.artist ?? "")))).toBe(true);
    expect(shelf.some((t) => nightProfile.byKey.has(trackKey(t)))).toBe(true); // yours
    expect(shelf.some((t) => !nightProfile.byKey.has(trackKey(t)))).toBe(true); // and new
    const elsewhere = new Set([...recs.recommended, ...recs.discover, ...(recs.moreLikeThis?.tracks ?? []), ...(recs.becauseYouListen?.tracks ?? [])].map(trackKey));
    expect(shelf.some((t) => elsewhere.has(trackKey(t)))).toBe(false);
    expect(shelf.every((t) => recs.origins?.[trackKey(t)] === "moment")).toBe(true);
    const yours = shelf.find((t) => nightProfile.byKey.has(trackKey(t)))!;
    expect(recs.reasons?.[trackKey(yours)]).toBe("You often play it at night");
  });

  it("no habits for this moment: no shelf", async () => {
    const recs = await recommend(nightProfile, world().source, {}, NOW, fixed, undefined, undefined, context(() => 0));
    expect(recs.moment).toEqual(NIGHT);
    expect(recs.rightNow).toBeNull();
  });

  it("songs that fit the moment move up in Recommended for you", async () => {
    const countOf = (list: SourceTrack[], artist: string) => list.filter((t) => t.artist === artist).length;
    const plain = await recommend(nightProfile, world().source, {}, NOW, fixed, undefined, undefined, context(() => 0));
    const night = await recommend(nightProfile, world().source, {}, NOW, fixed, undefined, undefined,
      context((t) => (t.artist === "Radiohead" ? -1 : t.artist === "Portishead" ? 1 : 0)));
    expect(countOf(night.recommended, "Portishead")).toBeGreaterThanOrEqual(countOf(plain.recommended, "Portishead"));
    const firstOf = (list: SourceTrack[], artist: string) => list.findIndex((t) => t.artist === artist);
    expect(firstOf(night.recommended, "Portishead")).toBeLessThan(firstOf(night.recommended, "Radiohead"));
  });

  it("made again for each part of the day: shows a few hours apart count once", async () => {
    const first = await recommend(nightProfile, world().source, {}, NOW, fixed, undefined, undefined, context());
    const again = await recommend(nightProfile, world().source, first.shown, NOW + 3_600_000, fixed, undefined, undefined, context());
    expect(Object.values(again.shown).every((times) => times.length === 1)).toBe(true);
    const later = await recommend(nightProfile, world().source, again.shown, NOW + 7 * 3_600_000, fixed, undefined, undefined, context());
    expect(Object.values(later.shown).some((times) => times.length === 2)).toBe(true);
    const plain = await recommend(nightProfile, world().source, (await recommend(nightProfile, world().source, {}, NOW, fixed)).shown, NOW + 3_600_000, fixed);
    expect(Object.values(plain.shown).some((times) => times.length === 2)).toBe(true); // as before without it
  });

  it("a set made for another moment is out of date", () => {
    expect(madeForAnotherMoment({ moment: NIGHT }, NIGHT)).toBe(false);
    expect(madeForAnotherMoment({ moment: NIGHT }, { part: "morning", weekend: false })).toBe(true);
    expect(madeForAnotherMoment({ moment: NIGHT }, { part: "night", weekend: true })).toBe(true);
    expect(madeForAnotherMoment({}, NIGHT)).toBe(true);
  });
});

describe("kept to your mix of genres (calibration)", () => {
  const item = (genre: string, score: number, i: number) => ({ c: { id: `${genre}${i}`, genre }, score });
  const shares = (c: { genre: string }) => new Map(c.genre ? [[c.genre, 1]] : []);

  it("half rock, half jazz: the first picks are about half each, though rock scores higher", () => {
    const scored = [...Array.from({ length: 10 }, (_, i) => item("rock", 1, i)), ...Array.from({ length: 10 }, (_, i) => item("jazz", 0.8, i))];
    const target = new Map([["rock", 0.5], ["jazz", 0.5]]);
    const first10 = calibrate(scored, target, shares).slice(0, 10);
    const rock = first10.filter((c) => c.genre === "rock").length;
    expect(rock).toBeGreaterThanOrEqual(4);
    expect(rock).toBeLessThanOrEqual(6);
    expect(genreOverlap(first10, target, shares)).toBeGreaterThan(0.8);
    expect(genreOverlap(scored.slice(0, 10).map((x) => x.c), target, shares)).toBe(0.5); // by score alone: all rock
  });

  it("a much better song still comes first; unknown genres neither help nor hurt; nothing is lost", () => {
    const scored = [item("jazz", 3, 0), item("", 2, 1), ...Array.from({ length: 6 }, (_, i) => item("rock", 1, i))];
    const out = calibrate(scored, new Map([["rock", 0.9], ["jazz", 0.1]]), shares);
    expect(out.slice(0, 2).map((c) => c.id).sort()).toEqual(["1", "jazz0"]);
    expect(out).toHaveLength(scored.length);
    expect(new Set(out).size).toBe(scored.length);
  });

  it("with music info's genres: more good artists than places, Recommended for you is kept closer to your mix", async () => {
    // Eight rock artists you play a little more, eight jazz ones a little less; you like both about equally.
    const rock = Array.from({ length: 8 }, (_, i) => `Rock ${i}`);
    const jazz = Array.from({ length: 8 }, (_, i) => `Jazz ${i}`);
    const profile = buildProfile([
      ...rock.map((a) => sig(song(`${a}-mine`, a), { plays: 12, totalPlays: 12 })),
      ...jazz.map((a) => sig(song(`${a}-mine`, a), { plays: 8, totalPlays: 8 })),
    ]);
    const source: RecSource = {
      artist: async (ref) => ({ id: ref.name, name: ref.name, description: null, artworkUrl: null, appearsOn: [], popular: songs(`${ref.name}-`, ref.name, 6), related: [], albums: [], singles: [] }),
      similar: async () => [],
      discover: async () => ({ newReleases: [], trending: [], topSongs: [] }),
    };
    const genreOf = (name: string) => new Map([[name.startsWith("Rock") ? "rock" : "jazz", 1]]);
    const jazzIn = (list: SourceTrack[]) => list.filter((t) => t.artist?.startsWith("Jazz")).length;
    const unbalanced = await recommend(profile, source, {}, NOW, fixed);
    expect(jazzIn(unbalanced.recommended)).toBe(0); // only your eight most played artists are looked at: all rock
    const recs = await recommend(profile, source, {}, NOW, fixed, {
      similar: () => [],
      preference: () => null,
      likedTag: () => null,
      explore: () => ({ deeper: null, next: null }),
      genreMix: () => new Map([["rock", 0.5], ["jazz", 0.5]]),
      genresOf: genreOf,
    });
    expect(jazzIn(recs.recommended)).toBeGreaterThanOrEqual(6);
    expect(recs.genreFit).toBeGreaterThan(0.8);
    expect(recs.recommended).toHaveLength(unbalanced.recommended.length);
  });
});
