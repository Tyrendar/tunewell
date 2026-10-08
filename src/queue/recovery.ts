import type { PlayerState } from "../player/types";

/** Waits before retrying after a network problem; then the error is left for the user. */
export const RETRY_DELAYS_MS = [2000, 5000, 10000];
/** After this many unplayable songs in a row, stop skipping (something bigger is wrong). */
export const MAX_CONSECUTIVE_SKIPS = 3;

/** The song itself can't be played: skip it. */
const SKIP = new Set(["not_found", "blocked", "media"]);
/** The connection or service had a problem: the same song may work in a moment. */
const RETRY = new Set(["network", "timeout", "source"]);

const REASONS: Record<string, string> = {
  not_found: "it's no longer available",
  blocked: "YouTube refused it",
  media: "the audio couldn't be played",
};

interface Deps {
  player: {
    getState(): PlayerState;
    subscribe(listener: () => void): () => void;
    retry(): Promise<void>;
  };
  queue: {
    /** Identity of the current queue entry (changes when the song changes). */
    currentId(): string | null;
    canAutoSkip(): boolean;
    skipCurrent(): void;
  };
  notify(message: string): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Keeps playback going when something fails: unplayable songs reached automatically
 * are skipped (with a message), network problems are retried with growing waits.
 */
export function connectRecovery({ player, queue, notify, setTimer = setTimeout, clearTimer = clearTimeout as (h: unknown) => void }: Deps) {
  let handledPlayId = -1;
  let retryEntry: string | null = null;
  let retries = 0;
  let skips = 0;
  let stoppedNotice = false;
  let timer: unknown = null;

  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  return player.subscribe(() => {
    const s = player.getState();
    if (s.status === "playing") {
      skips = 0;
      retries = 0;
      stoppedNotice = false;
      cancelTimer();
      return;
    }
    if (s.status !== "error" || !s.error || s.playId === handledPlayId) return;
    handledPlayId = s.playId;

    const entry = queue.currentId();
    if (entry !== retryEntry) {
      retryEntry = entry;
      retries = 0;
    }
    const code = s.error.code;

    if (RETRY.has(code) && retries < RETRY_DELAYS_MS.length) {
      const delay = RETRY_DELAYS_MS[retries++];
      cancelTimer();
      timer = setTimer(() => {
        timer = null;
        // Only if the user hasn't moved on and it's still failing.
        if (queue.currentId() === entry && player.getState().status === "error") void player.retry();
      }, delay);
      return;
    }

    if (SKIP.has(code) && queue.canAutoSkip()) {
      if (skips >= MAX_CONSECUTIVE_SKIPS) {
        if (!stoppedNotice) {
          stoppedNotice = true;
          notify(`Stopped: ${skips} songs in a row couldn't be played.`);
        }
        return;
      }
      skips++;
      notify(`Skipped "${s.track?.title ?? "a song"}": ${REASONS[code] ?? "it couldn't be played"}.`);
      queue.skipCurrent();
    }
  });
}
