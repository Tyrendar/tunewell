import { useSyncExternalStore } from "react";
import { platform } from "../platform";
import { player } from "../player/usePlayer";
import { QueueController, type ShuffleEngine } from "./QueueController";
import { recentPlays } from "./recentPlays";
import { shuffleSettings } from "./shuffle/settings";
import { shuffleTaste } from "./shuffle/taste";

/** Android's shuffle engine: the mode and settings chosen, your taste and listening history. */
const engine: ShuffleEngine = {
  mode: () => shuffleSettings.getState().mode,
  context: (recent) => {
    // Ordered with the taste read so far; a newer one is read for next time if it's old.
    void shuffleTaste.refresh();
    const { artistSeparation, avoidRepeatsDays, weights } = shuffleSettings.getState();
    return {
      now: Date.now(),
      profile: shuffleTaste.profile(),
      lastHeard: recentPlays.heardAt,
      recent,
      artistSeparation,
      avoidRepeatsDays,
      weights,
    };
  },
};

/**
 * The app's single queue, driving the single player. Android shuffles with the shuffle
 * engine (in the mode chosen in its settings); desktop shuffles as it always has.
 */
export const queue = new QueueController(player, Math.random, recentPlays.lastHeard, platform.isAndroid ? engine : undefined);

export function useQueueState() {
  return useSyncExternalStore(queue.subscribe, queue.getState);
}
