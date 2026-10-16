import { useSyncExternalStore } from "react";
import { player } from "../player/usePlayer";
import { QueueController } from "./QueueController";
import { recentPlays } from "./recentPlays";

/** The app's single queue, driving the single player. */
export const queue = new QueueController(player, Math.random, recentPlays.lastHeard);

export function useQueueState() {
  return useSyncExternalStore(queue.subscribe, queue.getState);
}
