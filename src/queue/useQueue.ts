import { useSyncExternalStore } from "react";
import { platform } from "../platform";
import { player } from "../player/usePlayer";
import { QueueController } from "./QueueController";
import { recentPlays } from "./recentPlays";
import { shuffleSettings } from "./shuffle/settings";

/**
 * The app's single queue, driving the single player. Android shuffles with the shuffle
 * engine (in the mode chosen in its settings); desktop shuffles as it always has.
 */
export const queue = new QueueController(
  player,
  Math.random,
  recentPlays.lastHeard,
  platform.isAndroid ? { mode: () => shuffleSettings.getState().mode } : undefined,
);

export function useQueueState() {
  return useSyncExternalStore(queue.subscribe, queue.getState);
}
