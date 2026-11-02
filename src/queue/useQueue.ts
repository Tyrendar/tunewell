import { useSyncExternalStore } from "react";
import { platform } from "../platform";
import { player } from "../player/usePlayer";
import { exclusions } from "../recommendations/exclusions";
import { recordIntent } from "../recommendations/intents";
import { recommendationsStore } from "../recommendations/store";
import type { SourceTrack } from "../sources";
import { QueueController, type ShuffleEngine } from "./QueueController";
import { recentPlays } from "./recentPlays";
import { shuffleSettings } from "./shuffle/settings";
import { shuffleTaste } from "./shuffle/taste";

/** Songs you might like, for Discovery: your recommendations, best first (your own rediscoveries left out). */
function suggestions(): SourceTrack[] {
  // Read once (saved, or made in the background); a later shuffle gets them if this one can't.
  void recommendationsStore.load();
  if (!exclusions.getState().loaded) void exclusions.load().catch(() => {});
  const recs = recommendationsStore.getState().recs;
  if (!recs) return [];
  return [...recs.recommended, ...(recs.becauseYouListen?.tracks ?? []), ...(recs.moreLikeThis?.tracks ?? []), ...recs.discover];
}

/** Android's shuffle engine: the mode and settings chosen, your taste and listening history. */
const engine: ShuffleEngine = {
  mode: () => shuffleSettings.getState().mode,
  context: (recent) => {
    // Ordered with the taste read so far; a newer one is read for next time if it's old.
    void shuffleTaste.refresh();
    const { artistSeparation, avoidRepeatsDays, weights, discovery } = shuffleSettings.getState();
    return {
      now: Date.now(),
      profile: shuffleTaste.profile(),
      lastHeard: recentPlays.heardAt,
      recent,
      artistSeparation,
      avoidRepeatsDays,
      weights,
      suggestions,
      discovery,
      excluded: exclusions.isTrackExcluded,
    };
  },
};

/**
 * The app's single queue, driving the single player. Android shuffles with the shuffle
 * engine (in the mode chosen in its settings); desktop shuffles as it always has.
 */
export const queue = new QueueController(
  player,
  Math.random,
  recentPlays.lastHeard,
  platform.isAndroid ? engine : undefined,
  platform.isAndroid ? recordIntent : undefined,
);

export function useQueueState() {
  return useSyncExternalStore(queue.subscribe, queue.getState);
}
