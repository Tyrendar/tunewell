import type { SourceTrack } from "../sources";
import type { PlayerStatus } from "../player/types";
import * as Q from "./queue";

/** What the controller needs from the player. */
export interface QueuePlayer {
  load(track: SourceTrack): Promise<void>;
  play(): Promise<void>;
  seek(positionSec: number): Promise<void>;
  getState(): { positionSec: number; status: PlayerStatus };
  onEnded(listener: () => void): () => void;
}

/** The queue as saved between runs (item ids are rebuilt on restore). */
export interface QueueSnapshot {
  tracks: SourceTrack[];
  index: number;
  shuffle: boolean;
  repeat: Q.RepeatMode;
  /** Original order while shuffled, as positions into `tracks`. */
  unshuffledOrder: number[];
  /** The songs you added (Add to queue, Play next), as positions into `tracks`. */
  queued?: number[];
}

/** Previous restarts the current song when you're further in than this. */
export const RESTART_THRESHOLD_SEC = 3;

/**
 * Connects the queue model to the player: whenever the current item changes,
 * it is loaded; when a song ends, the queue advances (respecting repeat).
 * The UI calls these methods and subscribes to the queue state.
 */
export class QueueController {
  private state: Q.QueueState = Q.EMPTY_QUEUE;
  private listeners = new Set<() => void>();
  private nextUid = 1;
  /** The current song was chosen directly (play now, picked in the queue), not reached by advancing. */
  private chosenDirectly = false;

  constructor(
    private readonly player: QueuePlayer,
    private readonly random: () => number = Math.random,
    /** When a song was last heard, if recently: shuffle plays songs you haven't heard first. */
    private readonly lastHeard?: Q.LastHeard,
  ) {
    player.onEnded(() => this.step(true));
  }

  getState = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  playNow = (track: SourceTrack) => {
    this.chosenDirectly = true;
    this.commit(Q.playNow(this.state, this.item(track)), true);
  };

  /** An unplayable song may be skipped automatically unless the user picked that very song. */
  canAutoSkip = () => !this.chosenDirectly && Q.current(this.state) !== undefined;

  /** Moves past the current (unplayable) song, as Next would. */
  skipCurrent = () => this.step(false);

  /** The queue in a form that can be saved and restored later. */
  snapshot = (): QueueSnapshot => {
    const uids = this.state.items.map((i) => i.uid);
    return {
      tracks: this.state.items.map((i) => i.track),
      index: this.state.index,
      shuffle: this.state.shuffle,
      repeat: this.state.repeat,
      unshuffledOrder: this.state.unshuffledOrder.map((uid) => uids.indexOf(uid)).filter((i) => i >= 0),
      queued: this.state.items.flatMap((item, i) => (item.queued ? [i] : [])),
    };
  };

  /** Restores a saved queue without loading anything; returns the current song, if any. */
  restore = (saved: QueueSnapshot): SourceTrack | undefined => {
    const queued = new Set(saved.queued ?? []);
    const items = saved.tracks.map((t, i) => (queued.has(i) ? { ...this.item(t), queued: true } : this.item(t)));
    const index = saved.index >= 0 && saved.index < items.length ? saved.index : items.length > 0 ? 0 : -1;
    this.chosenDirectly = false;
    this.commit(
      {
        items,
        index,
        shuffle: saved.shuffle,
        repeat: saved.repeat,
        unshuffledOrder: saved.shuffle ? saved.unshuffledOrder.filter((i) => items[i]).map((i) => items[i].uid) : [],
      },
      false,
    );
    return Q.current(this.state)?.track;
  };

  playNext = (track: SourceTrack) => {
    const idle = this.state.index < 0;
    this.commit(Q.playNext(this.state, this.item(track)), idle);
  };

  addToQueue = (track: SourceTrack) => {
    const idle = this.state.index < 0;
    this.commit(Q.addToQueue(this.state, this.item(track)), idle);
  };

  /**
   * Play a list: from `start` (default: the beginning), or with `shuffle: true`
   * shuffled, songs not heard recently first. `shuffle` also switches the queue's shuffle mode.
   */
  playAll = (tracks: SourceTrack[], options: { shuffle?: boolean; start?: number } = {}) => {
    if (tracks.length === 0) return;
    let state = this.state;
    if (options.shuffle !== undefined && options.shuffle !== state.shuffle) {
      state = { ...state, shuffle: options.shuffle, unshuffledOrder: [] };
    }
    const start = options.start ?? (options.shuffle ? null : 0);
    this.chosenDirectly = false;
    this.commit(Q.playList(state, tracks.map((t) => this.item(t)), start, this.random, this.lastHeard), true);
  };

  addAllToQueue = (tracks: SourceTrack[]) => {
    if (tracks.length === 0) return;
    const idle = this.state.index < 0;
    this.commit(Q.addAllToQueue(this.state, tracks.map((t) => this.item(t))), idle);
  };

  jumpTo = (uid: string) => {
    this.chosenDirectly = true;
    if (Q.current(this.state)?.uid === uid) return;
    this.commit(Q.jumpTo(this.state, uid), true);
  };

  remove = (uid: string) => this.commit(Q.remove(this.state, uid), false);
  moveUpcoming = (uid: string, to: number) => this.commit(Q.moveUpcoming(this.state, uid, to), false);
  clearUpcoming = () => this.commit(Q.clearUpcoming(this.state), false);
  /** Removes only the songs you added; the list being played stays. */
  clearQueued = () => this.commit(Q.clearQueued(this.state), false);
  toggleShuffle = () => this.setShuffle(!this.state.shuffle);
  setShuffle = (on: boolean) => this.commit(Q.setShuffle(this.state, on, this.random, this.lastHeard), false);
  cycleRepeat = () => this.commit(Q.cycleRepeat(this.state), false);
  setRepeat = (mode: Q.RepeatMode) => {
    if (mode !== this.state.repeat) this.commit({ ...this.state, repeat: mode }, false);
  };

  next = () => this.step(false);

  previous = () => {
    if (this.player.getState().positionSec > RESTART_THRESHOLD_SEC) {
      void this.player.seek(0);
      return;
    }
    const { state, moved } = Q.back(this.state);
    if (moved) this.commit(state, true);
    else void this.player.seek(0);
  };

  private step(auto: boolean) {
    let { state, action } = Q.advance(this.state, auto);
    // Repeating a shuffled queue: a new order for the next round, what was just heard last.
    if (action === "play" && state.shuffle && state.index === 0 && this.state.index === this.state.items.length - 1) {
      state = { ...state, items: Q.shuffleFresh(state.items, this.random, this.lastHeard) };
    }
    if (action === "play") this.chosenDirectly = false;
    if (action === "play") this.commit(state, true);
    else if (action === "replay") void this.player.seek(0).then(() => this.player.play());
    // "stop": the last song finished with repeat off; the player stays at its end.
  }

  private commit(next: Q.QueueState, loadCurrent: boolean) {
    if (next === this.state) return;
    this.state = next;
    this.listeners.forEach((l) => l());
    const item = Q.current(next);
    if (loadCurrent && item) void this.player.load(item.track);
  }

  private item(track: SourceTrack): Q.QueueItem {
    return { uid: `q${this.nextUid++}`, track };
  }
}
