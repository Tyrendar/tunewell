import type { MusicInfo } from "../recommendations/engine";
import { artistKey, type TasteProfile } from "../recommendations/profile";
import { crowd } from "./crowd";
import { genreExploration, genreTaste, tastePreference } from "./discovery";
import { metadataStore, type ArtistTag } from "./store";
import { ancestors, tagLabel, type TagKind } from "./tags";
import { likedGenres } from "../taste/likedGenres";
import type { TasteTag } from "./discovery";

/** A liked tag worth naming in a reason (of your top genre's score). */
const NAMED_MIN = 0.2;
/** An artist's genres for your mix: the strongest few, each passing some of its share to its parent genres. */
const MIX_GENRES = 4;
const MIX_TAG_MIN = 0.25;
const MIX_PARENT_SHARE = 0.5;
/** Your mix of genres is that of this many of your top artists, each as much as you like them. */
const MIX_ARTISTS = 100;

/** A genre you said you like counts at least this much in your genre taste (1: your top genre); its parents half. */
const LIKED_TASTE = 0.6;
/** The genres you said you like make up this much of your mix (all of it while your listening says nothing of genres). */
const LIKED_MIX_SHARE = 0.25;

/** Your genre taste with the genres you said you like in it, at least at LIKED_TASTE. */
export function withLikedGenres(taste: ReadonlyMap<string, TasteTag>, liked: readonly { tag: string; kind: TagKind }[]): Map<string, TasteTag> {
  const out = new Map(taste);
  const atLeast = (tag: string, kind: TagKind, score: number) => {
    if ((out.get(tag)?.score ?? 0) < score) out.set(tag, { tag, kind, score });
  };
  for (const g of liked) {
    atLeast(g.tag, g.kind, LIKED_TASTE);
    if (g.kind === "genre") ancestors(g.tag).forEach((p, i) => atLeast(p, "genre", LIKED_TASTE * MIX_PARENT_SHARE ** (i + 1)));
  }
  return out;
}

/** Your mix of genres with the genres you said you like taking LIKED_MIX_SHARE of it (still adding up to 1). */
export function mixWithLiked(mix: ReadonlyMap<string, number>, liked: readonly { tag: string; kind: TagKind }[]): Map<string, number> {
  const genres = liked.filter((g) => g.kind === "genre");
  if (genres.length === 0) return new Map(mix);
  const share = mix.size > 0 ? LIKED_MIX_SHARE : 1;
  const out = new Map([...mix].map(([g, w]) => [g, w * (1 - share)]));
  for (const g of genres) {
    for (const [tag, w] of genreShares([{ tag: g.tag, kind: "genre", weight: 1, from: ["you"] }])) out.set(tag, (out.get(tag) ?? 0) + (w * share) / genres.length);
  }
  return out;
}

/** An artist's genres as shares adding up to 1 ("persian rap" 0.5, "rap" 0.25, …), empty when unknown. */
export function genreShares(tags: ArtistTag[]): Map<string, number> {
  const out = new Map<string, number>();
  const genres = tags.filter((t) => t.kind === "genre" && t.weight >= MIX_TAG_MIN).sort((a, b) => b.weight - a.weight).slice(0, MIX_GENRES);
  for (const t of genres) {
    out.set(t.tag, (out.get(t.tag) ?? 0) + t.weight);
    ancestors(t.tag).forEach((g, i) => out.set(g, (out.get(g) ?? 0) + t.weight * MIX_PARENT_SHARE ** (i + 1)));
  }
  const total = [...out.values()].reduce((a, b) => a + b, 0);
  for (const [g, w] of out) out.set(g, w / total);
  return out;
}

/** Your mix of genres: your artists' shares, weighted by how much you like each (adding up to 1). */
export function genreMixOf(profile: TasteProfile, sharesOf: (name: string) => ReadonlyMap<string, number>): Map<string, number> {
  const mix = new Map<string, number>();
  for (const a of profile.artists.slice(0, MIX_ARTISTS)) {
    for (const [g, share] of sharesOf(a.name)) mix.set(g, (mix.get(g) ?? 0) + a.score * share);
  }
  const total = [...mix.values()].reduce((a, b) => a + b, 0);
  if (total > 0) for (const [g, w] of mix) mix.set(g, w / total);
  return mix;
}

/**
 * Music info for recommendations (Android): similar artists, genre preference and genre
 * exploration from what's been looked up, measured against the taste profile being used.
 * Null while nothing is known yet (recommendations are then made without it).
 */
export async function musicInfoFor(profile: TasteProfile): Promise<MusicInfo | null> {
  await Promise.all([metadataStore.load(), likedGenres.load()]);
  const all = metadataStore.getState().byKey;
  const liked = likedGenres.getState();
  if (all.size === 0 && liked.length === 0) return null;
  const tagsOf = metadataStore.tagsOf;
  // What you play, and the genres you said you like.
  const taste = withLikedGenres(genreTaste(profile, tagsOf), liked);
  const known = new Set(profile.artists.map((a) => artistKey(a.name)));
  for (const t of profile.tracks) known.add(artistKey(t.signals.track.artistName?.split(", ")[0] ?? ""));
  const isNew = (key: string) => !known.has(key) && !profile.dislikedArtists.has(key) && !profile.excludedArtists.has(key);
  const shares = new Map<string, Map<string, number>>();
  const sharesOf = (name: string) => {
    const k = artistKey(name);
    let s = shares.get(k);
    if (!s) shares.set(k, (s = genreShares(tagsOf(name))));
    return s;
  };
  let mix: Map<string, number> | null = null;
  return {
    similar: (name) => all.get(artistKey(name))?.similar ?? [],
    crowd: (seeds) => crowd.songsLike(seeds),
    preference: (name) => tastePreference(tagsOf(name), taste),
    genresOf: sharesOf,
    genreMix: () => (mix ??= mixWithLiked(genreMixOf(profile, sharesOf), liked)),
    likedTag(name) {
      const best = tagsOf(name)
        .filter((t) => t.kind !== "era" && (taste.get(t.tag)?.score ?? 0) >= NAMED_MIN)
        .sort((a, b) => b.weight * taste.get(b.tag)!.score - a.weight * taste.get(a.tag)!.score)[0];
      return best ? tagLabel(best.tag) : null;
    },
    explore(day) {
      const found = genreExploration(taste, all, tagsOf, isNew, day);
      return {
        deeper: found.deeper && { ...found.deeper, genre: tagLabel(found.deeper.genre) },
        next: found.next && { ...found.next, genre: tagLabel(found.next.genre), near: tagLabel(found.next.near) },
      };
    },
  };
}
