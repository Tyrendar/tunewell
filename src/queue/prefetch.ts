import type { PlayerState } from "../player/types";
import type { SourceTrack } from "../sources";
import { current, peekNext, type QueueState } from "./queue";

/**
 * Asks for the next song in the queue to be fetched ahead of time, so it starts
 * without a pause. The music service decides when: it waits until the song playing
 * now has finished downloading, so the two never share bandwidth.
 *
 * Only once the current song is actually playing, and only when the player and the
 * queue agree on what that is (just after a change, one may still lag the other).
 */
export function connectPrefetch(
  player: { getState(): PlayerState; subscribe(listener: () => void): () => void },
  queue: { getState(): QueueState; subscribe(listener: () => void): () => void },
  prefetch: (track: SourceTrack) => void,
): () => void {
  let requested: string | null = null;

  const check = () => {
    const p = player.getState();
    const q = queue.getState();
    const now = current(q);
    if (!p.track || p.status !== "playing" || !now || now.track.sourceId !== p.track.sourceId) return;
    const next = peekNext(q);
    if (!next || next.track.sourceId === p.track.sourceId) return;
    const key = `${p.playId}>${next.track.source}:${next.track.sourceId}`;
    if (key === requested) return;
    requested = key;
    prefetch(next.track);
  };

  const stopPlayer = player.subscribe(check);
  const stopQueue = queue.subscribe(check); // a different next song after a reorder or "play next"
  return () => {
    stopPlayer();
    stopQueue();
  };
}
