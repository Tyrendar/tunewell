import type { MusicInfo } from "../recommendations/engine";
import { artistKey, type TasteProfile } from "../recommendations/profile";
import { crowd } from "./crowd";
import { genreExploration, genreTaste, tastePreference } from "./discovery";
import { metadataStore } from "./store";
import { tagLabel } from "./tags";

/** A liked tag worth naming in a reason (of your top genre's score). */
const NAMED_MIN = 0.2;

/**
 * Music info for recommendations (Android): similar artists, genre preference and genre
 * exploration from what's been looked up, measured against the taste profile being used.
 * Null while nothing is known yet (recommendations are then made without it).
 */
export async function musicInfoFor(profile: TasteProfile): Promise<MusicInfo | null> {
  await metadataStore.load();
  const all = metadataStore.getState().byKey;
  if (all.size === 0) return null;
  const tagsOf = metadataStore.tagsOf;
  const taste = genreTaste(profile, tagsOf);
  const known = new Set(profile.artists.map((a) => artistKey(a.name)));
  for (const t of profile.tracks) known.add(artistKey(t.signals.track.artistName?.split(", ")[0] ?? ""));
  const isNew = (key: string) => !known.has(key) && !profile.dislikedArtists.has(key) && !profile.excludedArtists.has(key);
  return {
    similar: (name) => all.get(artistKey(name))?.similar ?? [],
    crowd: (seeds) => crowd.songsLike(seeds),
    preference: (name) => tastePreference(tagsOf(name), taste),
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
