import { metadataStore } from "../metadata/store";
import { CONTEXT, learnContext, momentOf, type TagsOf } from "./context";
import type { RecContext } from "./engine";
import type { TasteEvents } from "./signals";

/** An artist's tags that can carry a habit (genres, moods, scenes): the strongest few. */
const TAGS_KEPT = 4;
const TAG_MIN = 0.4;

export const contextTagsOf: TagsOf = (artist) =>
  metadataStore
    .tagsOf(artist)
    .filter((t) => t.kind !== "era" && t.weight >= TAG_MIN)
    .slice(0, TAGS_KEPT)
    .map((t) => ({ tag: t.tag, weight: t.weight }));

/** Android: your habits by time of day, for the moment `at`; null until there's enough listening. */
export async function contextFor(events: TasteEvents, at: number): Promise<RecContext | null> {
  await metadataStore.load().catch(() => {});
  const habits = learnContext(events, at, contextTagsOf);
  if (habits.plays < CONTEXT.minPlays) return null;
  const moment = momentOf(at);
  return { moment, lift: (track) => habits.lift(track, moment) };
}
