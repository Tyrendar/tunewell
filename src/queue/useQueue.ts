import { useSyncExternalStore } from "react";
import { player } from "../player/usePlayer";
import { QueueController } from "./QueueController";

/** The app's single queue, driving the single player. */
export const queue = new QueueController(player);

export function useQueueState() {
  return useSyncExternalStore(queue.subscribe, queue.getState);
}
