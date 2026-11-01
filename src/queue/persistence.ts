import type { PlayerState } from "../player/types";
import type { SourceTrack } from "../sources";
import type { QueueSnapshot } from "./QueueController";
import { SHUFFLE_MODES, type ShuffleState } from "./shuffle/engine";

/** What's saved between runs. */
export interface SavedPlayback {
  version: 1;
  queue: QueueSnapshot;
  positionSec: number;
}

const SAVE_DELAY_MS = 1000;
const POSITION_STEP_SEC = 5;

interface Queue {
  getState(): unknown;
  subscribe(listener: () => void): () => void;
  snapshot(): QueueSnapshot;
  restore(saved: QueueSnapshot): SourceTrack | undefined;
}
interface Player {
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  cue(track: SourceTrack, positionSec: number): void;
}

/**
 * Saves the queue and position: shortly after queue changes, every few seconds of
 * playback, and when playback pauses or stops. `flush` saves immediately (e.g. on close).
 */
export function connectPersistence(
  queue: Queue,
  player: Player,
  save: (value: SavedPlayback) => void,
  setTimer: (fn: () => void, ms: number) => unknown = setTimeout,
  clearTimer: (handle: unknown) => void = clearTimeout as (h: unknown) => void,
) {
  let timer: unknown = null;
  let savedPosition = -1;
  let lastStatus = player.getState().status;

  const write = () => {
    timer = null;
    const p = player.getState();
    const snapshot = queue.snapshot();
    const current = snapshot.tracks[snapshot.index];
    const positionSec = current && p.track?.sourceId === current.sourceId ? p.positionSec : 0;
    savedPosition = positionSec;
    save({ version: 1, queue: snapshot, positionSec });
  };
  const schedule = () => {
    if (timer === null) timer = setTimer(write, SAVE_DELAY_MS);
  };

  const stopQueue = queue.subscribe(schedule);
  const stopPlayer = player.subscribe(() => {
    const p = player.getState();
    const statusChanged = p.status !== lastStatus;
    lastStatus = p.status;
    if (statusChanged || Math.abs(p.positionSec - savedPosition) >= POSITION_STEP_SEC) schedule();
  });

  return {
    stop() {
      stopQueue();
      stopPlayer();
      if (timer !== null) clearTimer(timer);
    },
    /** Save right now (pending changes included). */
    flush() {
      if (timer !== null) clearTimer(timer);
      write();
    },
  };
}

function isTrack(t: unknown): t is SourceTrack {
  const o = t as Record<string, unknown>;
  return !!o && typeof o.source === "string" && typeof o.sourceId === "string" && typeof o.title === "string";
}

/** Checks saved data; anything unexpected is ignored rather than trusted. */
export function parseSaved(value: unknown): SavedPlayback | null {
  const v = value as Partial<SavedPlayback> | null;
  const q = v?.queue;
  if (!v || v.version !== 1 || !q || !Array.isArray(q.tracks) || !q.tracks.every(isTrack)) return null;
  if (typeof q.index !== "number" || typeof q.shuffle !== "boolean") return null;
  if (!["off", "queue", "track"].includes(q.repeat as string)) return null;
  const shuffleState = parseShuffleState(q.shuffleState);
  return {
    version: 1,
    queue: {
      tracks: q.tracks,
      index: q.index,
      shuffle: q.shuffle,
      repeat: q.repeat,
      unshuffledOrder: Array.isArray(q.unshuffledOrder) ? q.unshuffledOrder.filter((n) => Number.isInteger(n)) : [],
      queued: Array.isArray(q.queued) ? q.queued.filter((n) => Number.isInteger(n)) : [],
      ...(Array.isArray(q.suggested) && { suggested: q.suggested.filter((n) => Number.isInteger(n)) }),
      ...(shuffleState && { shuffleState }),
    },
    positionSec: typeof v.positionSec === "number" && v.positionSec > 0 ? v.positionSec : 0,
  };
}

/** The shuffle engine's saved mode, seed and round; anything odd is dropped (the queue then carries on as Classic). */
function parseShuffleState(v: unknown): ShuffleState | null {
  const s = v as Partial<ShuffleState> | null;
  if (!s || !SHUFFLE_MODES.includes(s.mode as ShuffleState["mode"])) return null;
  if (!Number.isInteger(s.seed) || !Number.isInteger(s.cycle) || s.seed! < 0 || s.cycle! < 0) return null;
  return { mode: s.mode!, seed: s.seed!, cycle: s.cycle! };
}

/** Puts a saved queue back, with the current song shown at its position (not loaded). */
export function restorePlayback(saved: SavedPlayback, queue: Queue, player: Player) {
  const current = queue.restore(saved.queue);
  if (current) player.cue(current, saved.positionSec);
}
