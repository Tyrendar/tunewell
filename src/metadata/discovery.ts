import { artistKey, type TasteProfile } from "../recommendations/profile";
import type { ArtistMeta, ArtistTag } from "./store";
import { ancestors, type TagKind } from "./tags";

/**
 * Discovery from music info: what you like in terms of genres, scenes and moods (your genre
 * taste), and artists you might like.
 *
 * Two things are kept apart, then combined:
 *  - similarity: how alike two artists sound, by what MusicBrainz and Last.fm say (their
 *    "similar artists" and shared tags), whatever you think of either;
 *  - preference: how much you like what leads there (the artists it's similar to, and its
 *    genres), from your listening: plays, repeats, favourites, playlists, skips.
 * A pick needs both: an artist very like one you skip all the time is no pick.
 */

export interface TasteTag {
  tag: string;
  kind: TagKind;
  /** 0..1: how much of your listening it describes (1: the most). */
  score: number;
}

/** How a subgenre's parent shares in its score (liking persian rap says something about rap). */
const PARENT_SHARE = 0.5;
/** Artists mostly skipped count against their genres this much (of a liked artist's weight). */
const DISLIKED_SHARE = 0.5;

/**
 * Your genre taste: each liked artist's tags, weighted by how much you like the artist (its
 * taste score: plays, favourites, playlists, skips), summed; the artists you mostly skip
 * count against theirs. Updates as listening does: it's worked out from the taste profile.
 */
export function genreTaste(profile: TasteProfile, tagsOf: (name: string) => ArtistTag[]): Map<string, TasteTag> {
  const sums = new Map<string, { kind: TagKind; sum: number }>();
  const add = (tag: string, kind: TagKind, amount: number) => {
    const s = sums.get(tag) ?? { kind, sum: 0 };
    s.sum += amount;
    sums.set(tag, s);
  };
  for (const a of profile.artists) {
    for (const t of tagsOf(a.name)) {
      add(t.tag, t.kind, a.score * t.weight);
      if (t.kind === "genre") ancestors(t.tag).forEach((g, i) => add(g, "genre", a.score * t.weight * PARENT_SHARE ** (i + 1)));
    }
  }
  const top = Math.max(1e-9, ...profile.artists.map((a) => a.score));
  for (const key of profile.dislikedArtists) {
    for (const t of tagsOf(key)) add(t.tag, t.kind, -DISLIKED_SHARE * top * t.weight);
  }
  const max = Math.max(1e-9, ...[...sums.values()].map((s) => s.sum));
  return new Map(
    [...sums]
      .filter(([, s]) => s.sum > 0)
      .map(([tag, s]) => [tag, { tag, kind: s.kind, score: Math.round((s.sum / max) * 1000) / 1000 }]),
  );
}

/** How much you like an artist's tags (0..1), or null when nothing about them is known. */
export function tastePreference(tags: ArtistTag[], taste: ReadonlyMap<string, TasteTag>): number | null {
  const counted = tags.filter((t) => t.kind !== "era");
  if (counted.length === 0) return null;
  const total = counted.reduce((sum, t) => sum + t.weight, 0);
  return counted.reduce((sum, t) => sum + t.weight * (taste.get(t.tag)?.score ?? 0), 0) / total;
}

/** The tags two artists share (strongest first). */
export function sharedTags(a: ArtistTag[], b: ArtistTag[], kinds: TagKind[] = ["genre", "scene", "mood"]): string[] {
  const theirs = new Map(b.map((t) => [t.tag, t.weight]));
  return a
    .filter((t) => kinds.includes(t.kind) && theirs.has(t.tag))
    .sort((x, y) => y.weight * theirs.get(y.tag)! - x.weight * theirs.get(x.tag)!)
    .map((t) => t.tag);
}

export interface ArtistPick {
  key: string;
  name: string;
  /** 0..1: how alike it is to artists you play (music info only). */
  similarity: number;
  /** 0..1: how much you like what leads to it (your listening). */
  preference: number;
  score: number;
  /** Your artists it's similar to, the most telling first. */
  because: string[];
  /** Its genres, scenes and moods you like, strongest first. */
  youLike: string[];
}

export const PICK_WEIGHTS = {
  similarity: 0.55,
  preference: 0.45,
  /** Of preference: the artists leading here, then its genres (when known). */
  viaArtists: 0.5,
};
/** Your artists whose similar artists are considered. */
const SOURCES = 40;

/**
 * Artists you might like: the similar artists of the ones you like, that you haven't played,
 * ranked by similarity and preference together, with the reasons.
 */
export function artistsForYou(
  profile: TasteProfile,
  all: ReadonlyMap<string, ArtistMeta>,
  tagsOf: (name: string) => ArtistTag[],
  taste: ReadonlyMap<string, TasteTag>,
  options: { limit?: number; excluded?: ReadonlySet<string> } = {},
): ArtistPick[] {
  const known = new Set(profile.tracks.map((t) => artistKey(t.signals.track.artistName?.split(", ")[0] ?? "")));
  profile.artists.forEach((a) => known.add(artistKey(a.name)));
  const unwanted = (key: string) =>
    known.has(key) || profile.dislikedArtists.has(key) || profile.excludedArtists.has(key) || options.excluded?.has(key);
  const top = Math.max(1e-9, profile.artists[0]?.score ?? 0);

  const found = new Map<string, { name: string; links: { from: string; match: number; affinity: number }[] }>();
  for (const a of profile.artists.slice(0, SOURCES)) {
    const meta = all.get(artistKey(a.name));
    const affinity = Math.min(1, a.score / top);
    for (const s of meta?.similar ?? []) {
      if (!s.key || unwanted(s.key) || s.match <= 0) continue;
      const f = found.get(s.key) ?? { name: s.name, links: [] };
      f.links.push({ from: a.name, match: s.match, affinity });
      found.set(s.key, f);
    }
  }

  const picks: ArtistPick[] = [];
  for (const [key, f] of found) {
    // Named similar by several of yours: surer (each further one fills part of what's left).
    const similarity = 1 - f.links.reduce((rest, l) => rest * (1 - l.match), 1);
    const matched = f.links.reduce((sum, l) => sum + l.match, 0);
    const viaArtists = f.links.reduce((sum, l) => sum + l.match * l.affinity, 0) / matched;
    const tags = tagsOf(f.name);
    const viaTags = tastePreference(tags, taste);
    const preference = viaTags === null ? viaArtists : PICK_WEIGHTS.viaArtists * viaArtists + (1 - PICK_WEIGHTS.viaArtists) * viaTags;
    picks.push({
      key,
      name: f.name,
      similarity: round(similarity),
      preference: round(preference),
      score: round(PICK_WEIGHTS.similarity * similarity + PICK_WEIGHTS.preference * preference),
      because: [...f.links].sort((x, y) => y.match * y.affinity - x.match * x.affinity).map((l) => l.from),
      youLike: tags
        .filter((t) => t.kind !== "era" && (taste.get(t.tag)?.score ?? 0) >= 0.2)
        .sort((x, y) => y.weight * taste.get(y.tag)!.score - x.weight * taste.get(x.tag)!.score)
        .map((t) => t.tag),
    });
  }
  return picks.sort((a, b) => b.score - a.score).slice(0, options.limit ?? 12);
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** "Similar to Portishead and Massive Attack · trip hop" (names and tags as they read in the app). */
export function explainPick(pick: Pick<ArtistPick, "because" | "youLike">, label: (tag: string) => string): string {
  const names = pick.because.slice(0, 2);
  const similar = names.length === 0 ? "" : `Similar to ${names.join(" and ")}${pick.because.length > 2 ? " and others" : ""}`;
  const liked = pick.youLike[0] ? label(pick.youLike[0]) : "";
  return [similar, liked].filter(Boolean).join(" · ");
}

export interface GenreExploration {
  /** More of a genre you like: artists in it you don't play yet. */
  deeper: { genre: string; artists: string[] } | null;
  /** A genre next to one you like that you hardly play, and artists in it. */
  next: { genre: string; near: string; artists: string[] } | null;
}

/** How strongly a tag must describe an artist for them to stand for it. */
const GENRE_ARTIST_MIN = 0.4;
/** A genre you play less than this (of your top) is new ground. */
const NEW_GROUND = 0.3;
const GENRE_ARTISTS = 6;

/**
 * Genre exploration, from the music info known locally:
 *  - deeper: one of your top genres (a different one each day), with artists in it new to you;
 *  - next: a genre that often goes with it (tagged on the same artists) or shares its parent,
 *    that you hardly play, with artists in it.
 * Related genres come from co-occurrence: genres tagged together on many artists are neighbours.
 */
export function genreExploration(
  taste: ReadonlyMap<string, TasteTag>,
  all: ReadonlyMap<string, ArtistMeta>,
  tagsOf: (name: string) => ArtistTag[],
  isNew: (key: string) => boolean,
  day = 0,
): GenreExploration {
  // Your top genres, subgenres favoured over their broad parents.
  const tops = [...taste.values()]
    .filter((t) => t.kind === "genre")
    .sort((a, b) => b.score * (1 + 0.3 * ancestors(b.tag).length) - a.score * (1 + 0.3 * ancestors(a.tag).length))
    .slice(0, 3);
  if (tops.length === 0) return { deeper: null, next: null };
  const genre = tops[day % tops.length].tag;

  const metas = [...all.values()];
  const tagged = metas.map((m) => ({ m, tags: tagsOf(m.name).filter((t) => t.kind === "genre") }));
  const artistsIn = (g: string) =>
    tagged
      .flatMap(({ m, tags }) => {
        const w = tags.find((t) => t.tag === g)?.weight ?? 0;
        return w >= GENRE_ARTIST_MIN && isNew(m.key) ? [{ name: m.name, w }] : [];
      })
      .sort((a, b) => b.w - a.w)
      .slice(0, GENRE_ARTISTS)
      .map((a) => a.name);

  // Neighbours: tagged together with it, weighted; or sharing its parent.
  const related = new Map<string, number>();
  const family = new Set([genre, ...ancestors(genre)]);
  for (const { tags } of tagged) {
    const here = tags.find((t) => t.tag === genre);
    if (!here) continue;
    for (const t of tags) if (!family.has(t.tag) && !ancestors(t.tag).includes(genre)) related.set(t.tag, (related.get(t.tag) ?? 0) + here.weight * t.weight);
  }
  const parent = ancestors(genre)[0];
  if (parent) {
    for (const { tags } of tagged) for (const t of tags) if (t.tag !== genre && ancestors(t.tag)[0] === parent) related.set(t.tag, (related.get(t.tag) ?? 0) + 0.5 * t.weight);
  }
  const neighbour = [...related]
    .filter(([g]) => (taste.get(g)?.score ?? 0) < NEW_GROUND)
    .sort((a, b) => b[1] - a[1])
    .map(([g]) => g)
    .find((g) => artistsIn(g).length > 0);

  const deeper = artistsIn(genre);
  return {
    deeper: deeper.length > 0 ? { genre, artists: deeper } : null,
    next: neighbour ? { genre: neighbour, near: genre, artists: artistsIn(neighbour) } : null,
  };
}
