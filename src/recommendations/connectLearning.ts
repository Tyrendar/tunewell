import { favoritesStore } from "../favorites/useFavorites";
import { listeningHooks } from "../library/useLibrary";
import { toSourceTrack, type LibraryTrack } from "../library/types";
import { metadataStore } from "../metadata/store";
import { current } from "../queue/queue";
import { queue } from "../queue/useQueue";
import type { LearnedRanking } from "./engine";
import { learnedWeight, learning } from "./learning";
import { artistKey, artistsOf, trackKey, type TasteProfile } from "./profile";

/** Tags of an artist kept with an outcome (their strongest genres and moods). */
const TAGS_KEPT = 3;
const TAG_MIN = 0.4;

const tagsOf = (artist: string | null) =>
  artist
    ? metadataStore
        .tagsOf(artist)
        .filter((t) => (t.kind === "genre" || t.kind === "mood") && t.weight >= TAG_MIN)
        .slice(0, TAGS_KEPT)
        .map((t) => t.tag)
    : [];

/** Artists you'd played before (the latest profile read): anything else is new to you. */
let knownArtists = new Set<string>();

/**
 * Android: notes where each song you play came from (a recommendation, or not), and records how
 * it went: played, skipped (quickly or later), saved.
 */
export function connectLearning(profile: () => TasteProfile | null): () => void {
  void learning.load();
  const isNew = (artist: string | null) => {
    const known = profile();
    if (known) knownArtists = new Set(known.artists.map((a) => artistKey(a.name)));
    return !!artist && !knownArtists.has(artistKey(artist));
  };
  listeningHooks.started = (track: LibraryTrack) => {
    const item = current(queue.getState());
    const fromHere = item && item.track.source === track.source && item.track.sourceId === track.sourceId ? item.origin : undefined;
    const artist = artistsOf(track.artistName)[0] ?? null;
    learning.started(track.id, fromHere ? { key: trackKey(toSourceTrack(track)), origin: fromHere, tags: tagsOf(artist), isNew: isNew(artist) } : null);
  };
  listeningHooks.counted = (trackId) => learning.played(trackId);
  listeningHooks.skipped = (trackId, listenedMs) => learning.skipped(trackId, listenedMs);
  // A song saved to favourites soon after it was recommended: the best outcome.
  let favourites = new Set(favoritesStore.getState().keys);
  const stopFavourites = favoritesStore.subscribe(() => {
    const now = favoritesStore.getState().keys;
    for (const key of now) if (!favourites.has(key)) learning.saved(key);
    favourites = new Set(now);
  });
  return () => {
    listeningHooks.started = listeningHooks.counted = listeningHooks.skipped = undefined;
    stopFavourites();
  };
}

/** What's been learned, for making recommendations with this profile. */
export async function learnedRankingFor(profile: TasteProfile): Promise<LearnedRanking> {
  await Promise.all([learning.load(), metadataStore.load()]);
  const learned = learning.learned();
  const known = new Set(profile.artists.map((a) => artistKey(a.name)));
  return {
    weight(origin, track) {
      const artist = track.artistRefs?.[0]?.name ?? artistsOf(track.artist)[0] ?? null;
      return learnedWeight(learned, origin, tagsOf(artist), !!artist && !known.has(artistKey(artist)));
    },
    mix: learned.mix,
  };
}
