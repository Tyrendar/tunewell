import type { ArtistPage, ArtistRef, DiscoverFeed, Release, SourceTrack } from "../sources/types";
import { momentKey, rankForMoment, type Moment } from "./context";
import { artistKey, artistsOf, trackKey, type TasteProfile } from "./profile";

/**
 * Recommendations: taste profile → candidate songs → ranking → sections.
 * Source-independent: YouTube (or any future source) is reached only through RecSource.
 */
export interface RecSource {
  artist(ref: ArtistRef): Promise<ArtistPage>;
  similar(track: SourceTrack): Promise<SourceTrack[]>;
  discover(): Promise<DiscoverFeed>;
}

export type Pool = "familiar" | "adjacent" | "explore";

/** Where a recommended song came from (learning.ts learns which work for you). */
export type RecOrigin = "radio" | "crowd" | "familiar" | "similar" | "explore" | "genre" | "moment" | "discovery";

/** What's been learned from how recommendations went (Android): optional. */
export interface LearnedRanking {
  /** Around 1: above for kinds of recommendation (and genres of new music) that work for you. */
  weight(origin: RecOrigin, track: SourceTrack): number;
  /** How many of each pool "Recommended for you" takes. */
  mix: Record<Pool, number>;
}

/** Your habits by time of day (Android, context.ts), for the moment recommendations are made for: optional. */
export interface RecContext {
  moment: Moment;
  /** How much more (above 0) or less you play this song, or its kind of music, at this moment (-1..1). */
  lift(track: SourceTrack): number;
}

/**
 * Music info (Android): what MusicBrainz and Last.fm say about artists, and your genre taste.
 * Optional: without it, recommendations are made as before.
 */
export interface MusicInfo {
  /** Last.fm's similar artists of one of yours (0..1 how alike). */
  similar(name: string): { name: string; match: number }[];
  /** 0..1: how much you like the artist's genres, moods and scene; null when nothing is known. */
  preference(name: string): number | null;
  /** The artist's tag you like most, as it reads ("Trip hop"), for reasons. */
  likedTag(name: string): string | null;
  /** Songs listeners of each of these songs also play (Last.fm, found on the source); optional. */
  crowd?(seeds: SourceTrack[]): Promise<{ seed: SourceTrack; tracks: SourceTrack[] }[]>;
  /** Your mix of genres (shares adding up to 1), for keeping "Recommended for you" to it; optional. */
  genreMix?(): ReadonlyMap<string, number>;
  /** An artist's genres as shares adding up to 1 (empty when unknown). */
  genresOf?(name: string): ReadonlyMap<string, number>;
  /** Genre exploration: more of a genre you like, and the genre next to it (artists new to you). */
  explore(day: number): {
    deeper: { genre: string; artists: string[] } | null;
    next: { genre: string; near: string; artists: string[] } | null;
  };
}

export const SIZES = { recommended: 20, section: 12, releases: 20 };
/** Share of "Recommended for you" from each pool (about 70 / 20 / 10). */
export const MIX: Record<Pool, number> = { familiar: 14, adjacent: 4, explore: 2 };
export const LIMITS = {
  topArtists: 8,
  similarArtists: 4,
  exploreArtists: 3,
  /** Songs whose "songs like this" radio is asked for: the latest played, and loved ones. */
  seeds: 6,
  /** Loved songs are picked among this many of the best (varying day to day, never random ones). */
  seedPool: 20,
  /** At most this many seeds by one artist, so one artist doesn't decide everything. */
  seedsPerArtist: 2,
  perArtist: 2,
  /** Songs played this much aren't recommended (you already know them). */
  heavyRecentPlays: 3,
  heavyTotalPlays: 8,
  /** A song shown this often without being played is dropped for a while. */
  maxShowsWithoutPlay: 3,
};
const DAY = 24 * 60 * 60 * 1000;
const SHOWN_MEMORY = 14 * DAY;
const SHOW_PENALTY_WINDOW = 7 * DAY;
const REDISCOVER_AFTER = 30 * DAY;
/** "Loved" for Rediscover: a favourite, or a few plays heard through, reaches this score. */
export const REDISCOVER_MIN_SCORE = 1.5;

export interface ReleaseItem extends Release {
  /** Whose release it is. */
  artist: string;
}

/** Raised when the way recommendations are made changes: saved older sets are made again. */
export const RECOMMENDATIONS_VERSION = 2;

export interface Recommendations {
  version?: number;
  generatedAt: number;
  recommended: SourceTrack[];
  becauseYouListen: { artist: string; tracks: SourceTrack[] } | null;
  moreLikeThis: { seed: SourceTrack; tracks: SourceTrack[] } | null;
  discover: SourceTrack[];
  rediscover: SourceTrack[];
  newReleases: { fromYourArtists: ReleaseItem[]; albums: ReleaseItem[]; singles: ReleaseItem[]; trending: SourceTrack[] };
  /** When each song was shown (for not repeating the same ones), kept two weeks. */
  shown: Record<string, number[]>;
  /** Why each song is recommended ("Similar to Portishead · Trip hop"), by song (source:id). */
  reasons?: Record<string, string>;
  /** Where each song came from (to learn which kinds work for you), by song. */
  origins?: Record<string, RecOrigin>;
  /** Music info (Android): more of a genre you like, and a genre next to it. */
  genreDeeper?: { genre: string; tracks: SourceTrack[] } | null;
  genreNext?: { genre: string; near: string; tracks: SourceTrack[] } | null;
  /** Time of day (Android): the moment it was made for, and songs for it (yours you play then, and new ones that fit). */
  moment?: Moment;
  rightNow?: SourceTrack[] | null;
  /** How close "Recommended for you" is to your mix of genres (0..1, music info). */
  genreFit?: number;
}

interface Candidate {
  track: SourceTrack;
  key: string;
  pool: Pool;
  /** 0..1: how close to the person's taste. */
  affinity: number;
  /** Where it came from (for "Because you listen to X" / "More like Y"); a song can come from several. */
  viaArtists: Set<string>;
  viaSeeds: Set<string>;
  /** Lists it was found in (radios of your songs, your artists' pages): more lists, a surer pick. */
  support: number;
  /** 0..1: how near the top of a "songs like this" radio it came (the radio's closest matches first). */
  closeness: number;
  /** Found (only) through what listeners of your songs also play (music info). */
  crowd?: boolean;
}

/** What makes a pick good, on top of the artist's affinity. */
export const RANK = {
  /** Each further list that suggests the song (at most 4 counted). */
  support: 0.15,
  maxSupport: 4,
  /** Near the top of a radio of one of your songs. */
  closeness: 0.25,
  /** A little variety between rebuilds; small next to the reasons above. */
  jitter: 0.05,
  /** Music info: an artist new to you, in genres you like (or not), moves up (or down) this much. */
  genre: 0.4,
  /** A Last.fm similar artist counts this much against one the source names (which has songs to go by). */
  lastfmSimilar: 1.5,
  /** What's been learned (a weight around 1) moves a song by this much of its log. */
  learned: 0.35,
  /** Time of day: a song that fits this moment (lift up to 1) moves up this much. */
  context: 0.3,
};

/**
 * Keeping "Recommended for you" to your mix of genres (calibration): each pick weighs its score
 * against how much further from yours it takes the list's genres (KL divergence, times the
 * songs counted), this much.
 * Someone who plays 70% rap and 30% jazz gets some jazz too, not only the rap that scores highest.
 */
export const CALIBRATION = { weight: 0.4, smoothing: 0.01, considered: 150 };
/** Time of day: songs in the shelf, how well a song must fit, and how often a new one comes in (1 in N). */
const RIGHT_NOW = { size: 12, minLift: 0.25, minSongs: 6, newEvery: 3 };
/** Rebuilt for a new part of the day: shows this close together count as one (not three in a day). */
const SHOWN_SPACING = 6 * 60 * 60 * 1000;
/** Songs whose listeners' other songs are asked for (the first seeds). */
const CROWD_SEEDS = 3;
/** Genre sections: artists asked for, and songs taken from each. */
const GENRE_ARTISTS_ASKED = 4;
const GENRE_SONGS_EACH = 3;

const mainArtist = (t: SourceTrack) => artistKey(t.artistRefs?.[0]?.name ?? artistsOf(t.artist)[0] ?? "");

async function settled<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch {
    return null; // one failed request leaves its part empty; the rest still works
  }
}

export async function recommend(
  profile: TasteProfile,
  source: RecSource,
  previouslyShown: Record<string, number[]>,
  now: number,
  random: () => number = Math.random,
  music?: MusicInfo,
  learned?: LearnedRanking,
  context?: RecContext,
): Promise<Recommendations> {
  const known = new Set(profile.artists.map((a) => artistKey(a.name)));
  const maxArtistScore = profile.artists[0]?.score ?? 1;
  // The artists whose songs are looked at: the ones you like most, kept to your mix of genres
  // (music info), so a genre you play less still gets some (else nothing of it could be picked).
  const target = music?.genreMix?.();
  const topArtists =
    target && target.size > 0 && music?.genresOf
      ? calibrate(
          profile.artists.slice(0, CALIBRATION.considered).map((a) => ({ c: a, score: a.score / maxArtistScore })),
          target,
          (a) => music.genresOf!(a.name),
          LIMITS.topArtists,
        ).slice(0, LIMITS.topArtists)
      : profile.artists.slice(0, LIMITS.topArtists);

  // 1. The person's artists, songs like their favourites, and what's new.
  const recent = mostRecent(profile);
  // Seeds lean to songs you play at this time of day (when your habits are known).
  const seeds = pickSeeds(profile, recent, random, context ? (t) => Math.exp(context.lift(t)) : undefined);
  const [pages, radios, feed, crowd] = await Promise.all([
    Promise.all(topArtists.map((a) => settled(source.artist({ name: a.name, id: null })))),
    Promise.all(seeds.map((s) => settled(source.similar(s)))),
    settled(source.discover()),
    music?.crowd ? settled(music.crowd(seeds.slice(0, CROWD_SEEDS))) : Promise.resolve(null),
  ]);
  const okPages = pages.filter((p): p is ArtistPage => p !== null);
  if (topArtists.length > 0 && okPages.length === 0 && radios.every((r) => r === null) && feed === null) {
    throw new Error("Couldn't reach the music source for recommendations.");
  }

  // 2. Similar artists (adjacent), and their similar artists (exploration). An artist named
  //    by several of yours, or by the ones you like most, comes first.
  const weightOf = (p: ArtistPage) => (profile.artists.find((a) => artistKey(a.name) === artistKey(p.name))?.score ?? 0) / maxArtistScore;
  const similar = withLastfmSimilar(rankSimilar(okPages, known, weightOf), music, topArtists, known, maxArtistScore);
  const adjacentPages = (await Promise.all(similar.slice(0, LIMITS.similarArtists).map((a) => settled(source.artist({ name: a.name, id: a.id })))))
    .filter((p): p is ArtistPage => p !== null);
  // Genre exploration (music info): pages of artists in a genre you like, and in the one next to it.
  const exploration = music?.explore(Math.floor(now / DAY)) ?? { deeper: null, next: null };
  const genrePagesWork = Promise.all(
    [exploration.deeper, exploration.next].map((g) =>
      g ? Promise.all(g.artists.slice(0, GENRE_ARTISTS_ASKED).map((name) => settled(source.artist({ name, id: null })))) : Promise.resolve([]),
    ),
  );
  const firstDegree = new Set(similar.map((a) => artistKey(a.name)));
  const secondDegree = rankSimilar(adjacentPages, new Set([...known, ...firstDegree]), () => 0.5);
  const explorePages = (await Promise.all(secondDegree.slice(0, LIMITS.exploreArtists).map((a) => settled(source.artist({ name: a.name, id: a.id })))))
    .filter((p): p is ArtistPage => p !== null);

  // 3. Candidates, classified by how familiar their main artist is.
  const poolOf = (t: SourceTrack): Pool => (known.has(mainArtist(t)) ? "familiar" : firstDegree.has(mainArtist(t)) ? "adjacent" : "explore");
  const similarStrength = new Map(similar.map((a) => [artistKey(a.name), a.weight / Math.max(1e-9, similar[0]?.weight ?? 1)]));
  // Music info: an artist new to you is closer the more you like their genres (and further if you avoid them).
  const genreLift = (t: SourceTrack) => {
    const liking = music?.preference(mainName(t));
    return liking === null || liking === undefined ? 0 : RANK.genre * (liking - 0.3);
  };
  const affinityOf = (t: SourceTrack): number => {
    const a = profile.artists.find((x) => artistKey(x.name) === mainArtist(t));
    if (a) return Math.min(1, a.score / maxArtistScore);
    // A similar artist: closer the more (and the more liked) of your artists name them.
    if (firstDegree.has(mainArtist(t))) return Math.max(0.05, 0.3 + 0.25 * (similarStrength.get(mainArtist(t)) ?? 0) + genreLift(t));
    return Math.max(0.05, 0.2 + genreLift(t));
  };
  // Only songs with a reason to be here: your artists, their similar artists, and songs like
  // yours. (Charts and trending songs have their own section; mixed in, they felt random.)
  const candidates = new Map<string, Candidate>();
  const add = (track: SourceTrack, via: { viaArtist?: string; viaSeed?: string; closeness?: number; crowd?: boolean } = {}) => {
    const key = trackKey(track);
    const c = candidates.get(key) ?? {
      track, key, pool: poolOf(track), affinity: affinityOf(track), viaArtists: new Set(), viaSeeds: new Set(), support: 0, closeness: 0,
      crowd: via.crowd,
    };
    if (!via.crowd) c.crowd = false; // found some other way too
    if (via.viaArtist) c.viaArtists.add(via.viaArtist);
    if (via.viaSeed) c.viaSeeds.add(via.viaSeed);
    c.support++;
    c.closeness = Math.max(c.closeness, via.closeness ?? 0);
    candidates.set(key, c);
  };
  okPages.forEach((p) => p.popular.slice(0, 10).forEach((t) => add(t)));
  radios.forEach((tracks, i) =>
    (tracks ?? []).forEach((t, at, all) => add(t, { viaSeed: trackKey(seeds[i]), closeness: 1 - at / Math.max(1, all.length) })),
  );
  // What listeners of your songs also play: like a radio, from the crowd rather than the source.
  (crowd ?? []).forEach(({ seed, tracks }) =>
    tracks.forEach((t, at, all) => add(t, { viaSeed: trackKey(seed), closeness: 1 - at / Math.max(1, all.length), crowd: true })),
  );
  adjacentPages.forEach((p) => p.popular.slice(0, 5).forEach((t) => add(t, { viaArtist: viaArtistOf(p, okPages) })));
  explorePages.forEach((p) => p.popular.slice(0, 3).forEach((t) => add(t)));

  // 4. Ranking: taste, novelty, nothing disliked, nothing over-familiar, no endless repeats.
  const shown = pruneShown(previouslyShown, now);
  const usable = [...candidates.values()].filter((c) => allowed(c, profile, shown));
  const originOf = (c: Candidate): RecOrigin =>
    c.crowd ? "crowd" : c.viaSeeds.size > 0 ? "radio" : c.pool === "familiar" ? "familiar" : c.pool === "adjacent" ? "similar" : "explore";
  // What's been learned: kinds of recommendation (and genres of new music) you take to move up.
  const learnedLift = (c: Candidate) => (learned ? RANK.learned * Math.log(learned.weight(originOf(c), c.track)) : 0);
  const contextLift = (c: Candidate) => (context ? RANK.context * context.lift(c.track) : 0);
  const scoreOf = (c: Candidate) =>
    learnedLift(c) +
    contextLift(c) +
    c.affinity +
    RANK.support * Math.min(c.support - 1, RANK.maxSupport) +
    RANK.closeness * c.closeness +
    novelty(c, profile) -
    repeatPenalty(c.key, profile, shown, now) +
    random() * RANK.jitter;
  const scored = usable.map((c) => ({ c, score: scoreOf(c) })).sort((a, b) => b.score - a.score);
  const ranked = scored.map((x) => x.c);

  // 5. Sections. A song appears in one section at most; the narrow sections are filled first
  //    so the broad "Recommended for you" doesn't leave them empty.
  const used = new Set<string>();
  const recentSeed = recent && seeds.find((s) => trackKey(s) === trackKey(recent));
  const moreLike = recentSeed
    ? { seed: recentSeed, tracks: take(ranked.filter((c) => c.viaSeeds.has(trackKey(recentSeed))), SIZES.section, used).map((c) => c.track) }
    : null;
  const because = becauseYouListen(profile, okPages, ranked, used, now);
  const discover = take(ranked.filter((c) => c.pool === "explore"), SIZES.section, used, new Map(), 1).map((c) => c.track);
  const rightNow = context ? momentSongs(profile, ranked, used, shown, context) : null;
  // Kept to your mix of genres (music info), like the artists the candidates came from.
  const genresOf = music?.genresOf ? (c: Candidate) => music.genresOf!(mainName(c.track)) : null;
  const calibrated = !!(target && target.size > 0 && genresOf);
  const recommended = mixPools(calibrated ? calibrate(scored, target!, genresOf!) : ranked, used, learned?.mix);
  const genreFit = calibrated ? genreOverlap(recommended, target!, genresOf!) : undefined;
  const rediscover = rediscoverTracks(profile, shown, now);

  // Genre sections: popular songs of artists in the genre, new to you, at most two each.
  const [deeperPages, nextPages] = await genrePagesWork;
  const genreSongs = (pages: (ArtistPage | null)[]) =>
    take(
      pages
        .filter((p): p is ArtistPage => p !== null)
        .flatMap((p) => p.popular.slice(0, GENRE_SONGS_EACH))
        .map((track): Candidate => ({ track, key: trackKey(track), pool: "explore", affinity: 0, viaArtists: new Set(), viaSeeds: new Set(), support: 1, closeness: 0 }))
        .filter((c) => !known.has(mainArtist(c.track)) && allowed(c, profile, shown)),
      SIZES.section,
      used,
    ).map((c) => c.track);
  const deeperTracks = exploration.deeper ? genreSongs(deeperPages) : [];
  const nextTracks = exploration.next ? genreSongs(nextPages) : [];

  // Why each song is here.
  const seedTitles = new Map(seeds.map((s) => [trackKey(s), s.title]));
  const reasons: Record<string, string> = {};
  const explain = (track: SourceTrack, why: string) => {
    const liked = music?.likedTag(mainName(track));
    reasons[trackKey(track)] = liked && !why.includes(liked) ? `${why} · ${liked}` : why;
  };
  for (const c of ranked) {
    const seed = [...c.viaSeeds].map((k) => seedTitles.get(k)).find(Boolean);
    const via = [...c.viaArtists][0] ?? similar.find((a) => artistKey(a.name) === mainArtist(c.track))?.via ?? viaArtistName(mainArtist(c.track), okPages);
    explain(c.track, seed && c.crowd ? `Listeners of “${seed}” play it` : seed ? `Like “${seed}”` : c.pool === "familiar" ? `You often play ${mainName(c.track)}` : via ? `Similar to ${via}` : "New to you");
  }
  const origins: Record<string, RecOrigin> = {};
  for (const c of ranked) origins[c.key] = originOf(c);
  for (const t of [...deeperTracks, ...nextTracks]) origins[trackKey(t)] = "genre";
  if (rightNow) {
    for (const { track, yours } of rightNow) {
      origins[trackKey(track)] = "moment";
      if (yours) explain(track, `You often play it ${MOMENT_WORDS[context!.moment.part]}`);
    }
  }
  if (exploration.deeper) deeperTracks.forEach((t) => explain(t, `More ${exploration.deeper!.genre}`));
  if (exploration.next) nextTracks.forEach((t) => explain(t, `Next to ${exploration.next!.near}`));

  const result: Recommendations = {
    version: RECOMMENDATIONS_VERSION,
    generatedAt: now,
    recommended: recommended.map((c) => c.track),
    becauseYouListen: because && because.tracks.length > 0 ? because : null,
    moreLikeThis: moreLike && moreLike.tracks.length > 0 ? moreLike : null,
    discover,
    rediscover,
    newReleases: newReleases(profile, okPages, feed, now),
    shown,
    ...((music || context) && { reasons, origins }),
    ...(music && {
      genreDeeper: exploration.deeper && deeperTracks.length > 0 ? { genre: exploration.deeper.genre, tracks: deeperTracks } : null,
      genreNext:
        exploration.next && nextTracks.length > 0 ? { genre: exploration.next.genre, near: exploration.next.near, tracks: nextTracks } : null,
    }),
    ...(genreFit !== undefined && { genreFit }),
    ...(context && { moment: context.moment, rightNow: rightNow ? rightNow.map((x) => x.track) : null }),
  };
  for (const t of [
    ...result.recommended,
    ...(result.becauseYouListen?.tracks ?? []),
    ...(result.moreLikeThis?.tracks ?? []),
    ...discover,
    ...rediscover,
    ...deeperTracks,
    ...nextTracks,
    ...(rightNow ?? []).map((x) => x.track),
  ]) {
    const times = (shown[trackKey(t)] ??= []);
    // Rebuilt for each part of the day (Android): shown again within hours counts once.
    if (context && times.length > 0 && now - times[times.length - 1] < SHOWN_SPACING) continue;
    times.push(now);
  }
  return result;
}

/**
 * Takes up to `n` unused candidates in order, at most `perArtist` per main artist (counted in
 * `perArtistCount`, which a section shares across its parts).
 */
function take(list: Candidate[], n: number, used: Set<string>, perArtistCount = new Map<string, number>(), perArtist = LIMITS.perArtist) {
  const out: Candidate[] = [];
  for (const c of list) {
    if (out.length >= n) break;
    const a = mainArtist(c.track);
    if (used.has(c.key) || (perArtistCount.get(a) ?? 0) >= perArtist) continue;
    out.push(c);
    used.add(c.key);
    perArtistCount.set(a, (perArtistCount.get(a) ?? 0) + 1);
  }
  return out;
}

/**
 * Seeds for "songs like this": the most recently played song, then loved songs picked among
 * the best few (the better loved, the likelier), at most two per artist, so the picks change
 * from one set to the next while always starting from songs you love.
 */
function pickSeeds(profile: TasteProfile, recent: SourceTrack | undefined, random: () => number, fit?: (t: SourceTrack) => number): SourceTrack[] {
  const pool = profile.tracks.filter((t) => t.score > 0).slice(0, LIMITS.seedPool);
  const seeds: SourceTrack[] = recent ? [recent] : [];
  const perArtist = new Map<string, number>();
  const count = (t: SourceTrack) => perArtist.set(mainArtist(t), (perArtist.get(mainArtist(t)) ?? 0) + 1);
  if (recent) count(recent);
  const left = pool.filter((t) => !recent || t.key !== trackKey(recent));
  while (seeds.length < LIMITS.seeds && left.length > 0) {
    const open = left.filter((t) => (perArtist.get(mainArtist(asSourceTrack(t.signals.track))) ?? 0) < LIMITS.seedsPerArtist);
    if (open.length === 0) break;
    const weightOf = (t: (typeof open)[number]) => (fit ? t.score * fit(asSourceTrack(t.signals.track)) : t.score);
    const total = open.reduce((sum, t) => sum + weightOf(t), 0);
    let roll = random() * total;
    const pick = open.find((t) => (roll -= weightOf(t)) <= 0) ?? open[open.length - 1];
    left.splice(left.indexOf(pick), 1);
    const track = asSourceTrack(pick.signals.track);
    seeds.push(track);
    count(track);
  }
  return seeds;
}

/** The most recently played (counted) song, as a playable track. */
function mostRecent(profile: TasteProfile): SourceTrack | undefined {
  const best = profile.tracks
    .filter((t) => t.signals.track.lastPlayedAt && t.score > 0)
    .sort((a, b) => (b.signals.track.lastPlayedAt ?? 0) - (a.signals.track.lastPlayedAt ?? 0))[0];
  return best ? asSourceTrack(best.signals.track) : undefined;
}

function asSourceTrack(t: TasteProfile["tracks"][number]["signals"]["track"] | SourceTrack): SourceTrack {
  if ("artistName" in t) {
    return {
      source: t.source, sourceId: t.sourceId, title: t.title, artist: t.artistName, album: t.albumTitle,
      durationMs: t.durationMs, artworkUrl: t.artworkUrl, thumbnailUrl: t.thumbnailUrl, sourceUrl: t.sourceUrl,
    };
  }
  return t;
}

/**
 * Similar artists named by the given pages, excluding `exclude`: named by more of them, and
 * by better-liked ones (`weightOf`, 0..1), first. Each mention counts at least a little.
 */
function rankSimilar(pages: ArtistPage[], exclude: Set<string>, weightOf: (page: ArtistPage) => number) {
  const counts = new Map<string, { id: string; name: string; count: number; weight: number }>();
  for (const p of pages) {
    for (const r of p.related) {
      const k = artistKey(r.name);
      if (exclude.has(k)) continue;
      const entry = counts.get(k) ?? { id: r.id, name: r.name, count: 0, weight: 0 };
      entry.count++;
      entry.weight += 0.5 + weightOf(p);
      counts.set(k, entry);
    }
  }
  return [...counts.values()].sort((a, b) => b.weight - a.weight);
}

/**
 * Adds Last.fm's similar artists (music info) to the source's: named by more of your artists,
 * and liked ones, first, as there. Each keeps which of yours named it most (`via`).
 */
function withLastfmSimilar(
  fromSource: { id: string; name: string; count: number; weight: number }[],
  music: MusicInfo | undefined,
  topArtists: TasteProfile["artists"],
  known: Set<string>,
  maxArtistScore: number,
): { id: string | null; name: string; count: number; weight: number; via?: string }[] {
  if (!music) return fromSource;
  const all = new Map<string, { id: string | null; name: string; count: number; weight: number; via?: string; best: number }>(
    fromSource.map((a) => [artistKey(a.name), { ...a, best: 0 }]),
  );
  for (const mine of topArtists) {
    const liking = mine.score / maxArtistScore;
    for (const s of music.similar(mine.name)) {
      const k = artistKey(s.name);
      if (!k || known.has(k) || s.match <= 0) continue;
      const entry = all.get(k) ?? { id: null, name: s.name, count: 0, weight: 0, best: 0 };
      const add = RANK.lastfmSimilar * s.match * (0.5 + liking);
      entry.count++;
      entry.weight += add;
      if (add > entry.best) [entry.best, entry.via] = [add, mine.name];
      all.set(k, entry);
    }
  }
  return [...all.values()].sort((a, b) => b.weight - a.weight).map(({ best: _best, ...a }) => a);
}

/** Which of your artists' pages lists this artist (key) as similar. */
function viaArtistName(key: string, ownPages: ArtistPage[]): string | undefined {
  return ownPages.find((p) => p.related.some((r) => artistKey(r.name) === key))?.name;
}

const mainName = (t: SourceTrack) => t.artistRefs?.[0]?.name ?? artistsOf(t.artist)[0] ?? "";

/** Which of the person's artists lists this artist as similar. */
function viaArtistOf(page: ArtistPage, ownPages: ArtistPage[]): string | undefined {
  return ownPages.find((p) => p.related.some((r) => artistKey(r.name) === artistKey(page.name)))?.name;
}

function pruneShown(shown: Record<string, number[]>, now: number): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [key, times] of Object.entries(shown)) {
    const recent = times.filter((t) => now - t < SHOWN_MEMORY);
    if (recent.length > 0) out[key] = recent;
  }
  return out;
}

/** Shows since the person last played the song (playing it means it was a good pick). */
function showsWithoutPlay(key: string, profile: TasteProfile, shown: Record<string, number[]>, since: number) {
  const lastPlayed = profile.byKey.get(key)?.signals.track.lastPlayedAt ?? 0;
  return (shown[key] ?? []).filter((t) => t >= since && t > lastPlayed).length;
}

/** Not for recommending: disliked or excluded (the song, or an artist known only from excluded songs). */
function unwanted(profile: TasteProfile, key: string, artists: string[]): boolean {
  return profile.dislikedTracks.has(key) || profile.excludedTracks.has(key) ||
    artists.some((a) => profile.dislikedArtists.has(a) || profile.excludedArtists.has(a));
}

function allowed(c: Candidate, profile: TasteProfile, shown: Record<string, number[]>): boolean {
  if (unwanted(profile, c.key, [mainArtist(c.track)])) return false;
  const mine = profile.byKey.get(c.key)?.signals;
  if (mine && mine.skips > 0 && mine.totalPlays === 0) return false; // tried and skipped
  if (mine && (mine.recentPlays >= LIMITS.heavyRecentPlays || mine.totalPlays >= LIMITS.heavyTotalPlays)) return false;
  return showsWithoutPlay(c.key, profile, shown, 0) < LIMITS.maxShowsWithoutPlay;
}

/** Songs the person hasn't heard get a boost; ones heard a little, a small one. */
function novelty(c: Candidate, profile: TasteProfile): number {
  const mine = profile.byKey.get(c.key)?.signals;
  if (!mine || mine.totalPlays === 0) return 0.4;
  return mine.totalPlays <= 2 ? 0.1 : 0;
}

function repeatPenalty(key: string, profile: TasteProfile, shown: Record<string, number[]>, now: number): number {
  return 0.35 * showsWithoutPlay(key, profile, shown, now - SHOW_PENALTY_WINDOW);
}

/**
 * "Recommended for you": about 70% familiar, 20% adjacent, 10% exploration, spread evenly.
 * Normally at most 2 songs per artist; someone who listens to few artists gets more of each,
 * just enough to fill the familiar share (otherwise it couldn't be 70% familiar).
 */
function mixPools(ranked: Candidate[], used: Set<string>, mix: Record<Pool, number> = MIX): Candidate[] {
  const byPool = {} as Record<Pool, Candidate[]>;
  const perArtistCount = new Map<string, number>();
  let shortfall = 0;
  for (const pool of ["familiar", "adjacent", "explore"] as Pool[]) {
    const inPool = ranked.filter((c) => c.pool === pool);
    const artists = new Set(inPool.map((c) => mainArtist(c.track))).size;
    const cap = Math.max(LIMITS.perArtist, Math.ceil(mix[pool] / Math.max(1, artists)));
    byPool[pool] = take(inPool, mix[pool], used, perArtistCount, cap);
    shortfall += mix[pool] - byPool[pool].length;
  }
  // A short pool is filled from the others, keeping the same per-artist counts.
  const extra = shortfall > 0 ? take(ranked, shortfall, used, perArtistCount, LIMITS.perArtist) : [];
  const total = mix.familiar + mix.adjacent + mix.explore;
  const out: Candidate[] = [];
  const taken: Record<Pool, number> = { familiar: 0, adjacent: 0, explore: 0 };
  while (out.length < total) {
    const next = (["familiar", "adjacent", "explore"] as Pool[])
      .filter((p) => taken[p] < byPool[p].length)
      .sort((a, b) => taken[a] / mix[a] - taken[b] / mix[b])[0];
    if (!next) break;
    out.push(byPool[next][taken[next]++]);
  }
  return [...out, ...extra];
}

/**
 * Calibration (Steck, "Calibrated recommendations", 2018): candidates reordered so that the
 * first ones, taken together, have about your mix of genres. Each next pick is the one whose
 * score, less how much further from your mix it takes the list (the change in n × KL, so the
 * pull stays the same however long the list), is highest. Songs whose genres aren't known
 * neither help nor hurt. The rest follow in their own order.
 */
export function calibrate<C>(
  scored: { c: C; score: number }[],
  target: ReadonlyMap<string, number>,
  genresOf: (c: C) => ReadonlyMap<string, number>,
  picks = 3 * (MIX.familiar + MIX.adjacent + MIX.explore),
): C[] {
  const left = scored.slice(0, CALIBRATION.considered);
  const sum = new Map<string, number>();
  let counted = 0;
  const out: C[] = [];
  const none = new Map<string, number>();
  /** n × KL(your mix ‖ the list's), with `extra` added to the list. */
  const spread = (extra: ReadonlyMap<string, number>) => {
    const n = counted + (extra.size > 0 ? 1 : 0);
    if (n === 0) return 0;
    let d = 0;
    for (const [g, p] of target) {
      const q = ((sum.get(g) ?? 0) + (extra.get(g) ?? 0)) / n;
      d += p * Math.log(p / ((1 - CALIBRATION.smoothing) * q + CALIBRATION.smoothing * p));
    }
    return n * d;
  };
  while (out.length < picks && left.length > 0) {
    const now = spread(none);
    let best = 0;
    let bestValue = -Infinity;
    for (let i = 0; i < left.length; i++) {
      const genres = genresOf(left[i].c);
      const value = left[i].score - (genres.size > 0 ? CALIBRATION.weight * (spread(genres) - now) : 0);
      if (value > bestValue) [best, bestValue] = [i, value];
    }
    const [{ c }] = left.splice(best, 1);
    const genres = genresOf(c);
    if (genres.size > 0) {
      counted++;
      for (const [g, share] of genres) sum.set(g, (sum.get(g) ?? 0) + share);
    }
    out.push(c);
  }
  const taken = new Set(out);
  return [...out, ...scored.map((x) => x.c).filter((c) => !taken.has(c))];
}

/** 0..1: how much a list's genres overlap with your mix (1: the same shares). */
export function genreOverlap<C>(list: C[], target: ReadonlyMap<string, number>, genresOf: (c: C) => ReadonlyMap<string, number>): number {
  const sum = new Map<string, number>();
  let n = 0;
  for (const c of list) {
    const g = genresOf(c);
    if (g.size === 0) continue;
    n++;
    for (const [tag, share] of g) sum.set(tag, (sum.get(tag) ?? 0) + share);
  }
  if (n === 0) return 0;
  let overlap = 0;
  for (const [tag, p] of target) overlap += Math.min(p, (sum.get(tag) ?? 0) / n);
  return Math.round(overlap * 1000) / 1000;
}

const MOMENT_WORDS: Record<Moment["part"], string> = { morning: "in the morning", afternoon: "in the afternoon", evening: "in the evening", night: "at night" };

/**
 * Songs for this moment: yours that you play at this time of day more than at others (by how
 * much you like them and how well they fit), with a new one that fits every few songs.
 * Null when your habits don't tell this moment apart.
 */
function momentSongs(profile: TasteProfile, ranked: Candidate[], used: Set<string>, shown: Record<string, number[]>, context: RecContext) {
  const yours = profile.tracks
    .filter((t) => t.score > 0 && !used.has(t.key) && !unwanted(profile, t.key, [mainArtist(asSourceTrack(t.signals.track))]))
    .filter((t) => showsWithoutPlay(t.key, profile, shown, 0) < LIMITS.maxShowsWithoutPlay)
    .map((t) => {
      const track = asSourceTrack(t.signals.track);
      return { track, lift: context.lift(track), score: t.score };
    })
    .filter((t) => t.lift >= RIGHT_NOW.minLift)
    .sort((a, b) => rankForMoment(b.score, b.lift) - rankForMoment(a.score, a.lift));
  const fresh = ranked.filter((c) => c.pool !== "familiar" && !used.has(c.key) && context.lift(c.track) >= RIGHT_NOW.minLift);
  const out: { track: SourceTrack; yours: boolean }[] = [];
  const perArtist = new Map<string, number>();
  const fits = (t: SourceTrack) => (perArtist.get(mainArtist(t)) ?? 0) < LIMITS.perArtist && !used.has(trackKey(t));
  const put = (t: SourceTrack, mine: boolean) => {
    out.push({ track: t, yours: mine });
    used.add(trackKey(t));
    perArtist.set(mainArtist(t), (perArtist.get(mainArtist(t)) ?? 0) + 1);
  };
  let y = 0;
  let f = 0;
  while (out.length < RIGHT_NOW.size && (y < yours.length || f < fresh.length)) {
    const wantNew = (out.length + 1) % RIGHT_NOW.newEvery === 0;
    if ((wantNew || y >= yours.length) && f < fresh.length) {
      const c = fresh[f++];
      if (fits(c.track)) put(c.track, false);
    } else {
      const t = yours[y++];
      if (fits(t.track)) put(t.track, true);
    }
  }
  if (out.length < RIGHT_NOW.minSongs) {
    out.forEach((x) => used.delete(trackKey(x.track)));
    return null;
  }
  return out;
}

/** Saved recommendations were made for another moment than this one (Android: made again). */
export const madeForAnotherMoment = (recs: Pick<Recommendations, "moment">, now: Moment) => !recs.moment || momentKey(recs.moment) !== momentKey(now);

function becauseYouListen(profile: TasteProfile, pages: ArtistPage[], ranked: Candidate[], used: Set<string>, now: number) {
  // Rotate daily between the top three artists, so the section changes.
  const choices = pages.slice(0, 3);
  const page = choices[Math.floor(now / DAY) % Math.max(1, choices.length)];
  if (!page) return null;
  const own = artistKey(page.name);
  const relatedNames = new Set(page.related.map((r) => artistKey(r.name)));
  const seedKeys = new Set(profile.tracks.filter((t) => artistsOf(t.signals.track.artistName).some((a) => artistKey(a) === own)).map((t) => t.key));
  const fits = ranked.filter(
    (c) => mainArtist(c.track) !== own && (relatedNames.has(mainArtist(c.track)) || [...c.viaSeeds].some((s) => seedKeys.has(s))),
  );
  return { artist: page.name, tracks: take(fits, SIZES.section, used).map((c) => c.track) };
}

function rediscoverTracks(profile: TasteProfile, shown: Record<string, number[]>, now: number): SourceTrack[] {
  return profile.tracks
    .filter((t) => t.score >= REDISCOVER_MIN_SCORE && (t.signals.track.lastPlayedAt ?? 0) < now - REDISCOVER_AFTER && !profile.dislikedTracks.has(t.key))
    .filter((t) => showsWithoutPlay(t.key, profile, shown, 0) < LIMITS.maxShowsWithoutPlay)
    .slice(0, SIZES.section)
    .map((t) => asSourceTrack(t.signals.track));
}

function newReleases(profile: TasteProfile, pages: ArtistPage[], feed: DiscoverFeed | null, now: number): Recommendations["newReleases"] {
  const thisYear = new Date(now).getFullYear();
  const affinity = (name: string) => profile.artists.find((a) => artistKey(a.name) === artistKey(name))?.score ?? 0;
  // Sources often give only the year: "new" is this year or last.
  const fromYourArtists = pages
    .flatMap((p) => [...p.albums, ...p.singles].map((r) => ({ ...r, artist: p.name })))
    .filter((r) => Number(r.year) >= thisYear - 1)
    .sort((a, b) => Number(b.year) - Number(a.year) || affinity(b.artist) - affinity(a.artist))
    .slice(0, SIZES.releases);
  const listed = new Set(fromYourArtists.map((r) => r.id)); // not shown twice
  const releases = (feed?.newReleases ?? [])
    .filter((r) => !listed.has(r.id))
    .map((r) => ({ ...r, artist: r.artistRefs?.map((a) => a.name).join(", ") ?? "" }))
    .filter((r) => !artistsOf(r.artist).some((a) => profile.dislikedArtists.has(artistKey(a)) || profile.excludedArtists.has(artistKey(a))))
    // The person's own artists first; otherwise the source's order.
    .map((r, i) => ({ r, i, mine: artistsOf(r.artist).some((a) => affinity(a) > 0) ? 0 : 1 }))
    .sort((a, b) => a.mine - b.mine || a.i - b.i)
    .map((x) => x.r);
  const isSingle = (r: Release) => /single|ep/i.test(r.kind ?? "");
  const seen = new Set<string>();
  const trending = [...(feed?.trending ?? []), ...(feed?.topSongs ?? [])]
    .filter((t) => !seen.has(trackKey(t)) && seen.add(trackKey(t)) !== undefined)
    .filter((t) => !unwanted(profile, trackKey(t), [mainArtist(t)]))
    .slice(0, SIZES.releases);
  return {
    fromYourArtists,
    albums: releases.filter((r) => !isSingle(r)).slice(0, SIZES.releases),
    singles: releases.filter(isSingle).slice(0, SIZES.releases),
    trending,
  };
}
