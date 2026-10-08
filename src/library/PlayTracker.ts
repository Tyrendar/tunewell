import type { SourceTrack } from "../sources";
import type { PlayerState } from "../player/types";
import type { LibraryApi } from "./libraryApi";

/** A play counts after this much actual listening, or half the song if it's shorter. */
export const PLAY_THRESHOLD_SEC = 30;
/** Position jumps bigger than this are seeks, not listening. */
const MAX_STEP_SEC = 2;
/** While a counted song keeps playing, its history entry is updated this often (listening time). */
export const HISTORY_SYNC_SEC = 30;

export function playThresholdSec(durationSec: number): number {
  return durationSec > 0 ? Math.min(PLAY_THRESHOLD_SEC, durationSec / 2) : PLAY_THRESHOLD_SEC;
}

export interface TrackedPlayer {
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  onEnded(listener: () => void): () => void;
}

export type TrackerApi = Pick<LibraryApi, "trackStarted" | "playCounted" | "historyUpdate" | "recordSkip">;

interface Session {
  playId: number;
  track: SourceTrack;
  /** Library id once saved (null if saving failed). Saved when playback actually starts. */
  saved: Promise<number | null> | null;
  /** When this listen began (first real playback). */
  startedAt: number | null;
  /** Playback failed (not the user's choice, so moving on isn't a skip). */
  failed: boolean;
  listenedSec: number;
  lastPositionSec: number;
  /** History entry id once the play counted. */
  history: Promise<number | null> | null;
  /** Listening time last written to the history entry. */
  syncedSec: number;
}

/**
 * Watches the player and records listening:
 *  - a song is saved to the library when it actually starts playing;
 *  - once real listening passes the threshold, the play counts: the song's stats
 *    go up and a history entry starts (seeks, buffering and pauses don't count);
 *  - the entry's listened time is kept up to date, and it's marked complete if
 *    the song plays to its end. A song looped with repeat-track is one listen per loop.
 */
export class PlayTracker {
  private session: Session | null = null;

  constructor(
    private readonly player: TrackedPlayer,
    private readonly api: TrackerApi,
    /** Called when the library or history changed (so views can refresh). */
    private readonly onChanged: () => void = () => {},
    private readonly now: () => number = Date.now,
  ) {
    player.subscribe(() => this.update());
    player.onEnded(() => {
      if (!this.session) return;
      this.finish(true);
      // The next loop (repeat-track) is a new listen of the same saved song.
      this.session = {
        ...this.session,
        startedAt: null,
        listenedSec: 0,
        lastPositionSec: 0,
        history: null,
        syncedSec: 0,
        failed: false,
      };
    });
  }

  private update() {
    const s = this.player.getState();
    if (!s.track) {
      this.finish(false);
      this.session = null;
      return;
    }
    if (!this.session || this.session.playId !== s.playId) {
      this.finish(false);
      this.session = {
        playId: s.playId,
        track: s.track,
        saved: null,
        startedAt: null,
        listenedSec: 0,
        lastPositionSec: s.positionSec,
        history: null,
        syncedSec: 0,
        failed: false,
      };
    }
    const session = this.session;
    if (s.status === "error") session.failed = true;
    const playing = s.status === "playing";

    if (playing && !session.saved) session.saved = this.save(session.track);
    if (playing && session.startedAt === null) session.startedAt = this.now();

    if (playing && !s.buffering) {
      const step = s.positionSec - session.lastPositionSec;
      if (step > 0 && step <= MAX_STEP_SEC) session.listenedSec += step;
    }
    session.lastPositionSec = s.positionSec;

    if (!session.history && session.saved && session.listenedSec >= playThresholdSec(s.durationSec)) {
      session.syncedSec = session.listenedSec;
      session.history = this.count(session.saved, session.startedAt ?? this.now(), session.listenedSec);
    } else if (session.history && session.listenedSec - session.syncedSec >= HISTORY_SYNC_SEC) {
      session.syncedSec = session.listenedSec;
      void this.sync(session.history, session.listenedSec, false);
    }
  }

  /** Final update for the current listen, if it counted. */
  /** End of a listen: update its history entry, or (started, abandoned before counting) record a skip. */
  private finish(completed: boolean) {
    const session = this.session;
    if (!session) return;
    if (session.history) void this.sync(session.history, session.listenedSec, completed);
    else if (session.saved && !session.failed && !completed) void this.skip(session.saved, session.listenedSec);
  }

  private async skip(saved: Promise<number | null>, listenedSec: number) {
    const id = await saved;
    if (id === null) return;
    try {
      await this.api.recordSkip(id, listenedSec * 1000);
    } catch (e) {
      console.error("Couldn't record the skip:", e);
    }
  }

  private async save(track: SourceTrack): Promise<number | null> {
    try {
      const saved = await this.api.trackStarted(track);
      this.onChanged();
      return saved.id;
    } catch (e) {
      console.error("Couldn't save track to the library:", e);
      return null;
    }
  }

  private async count(saved: Promise<number | null>, startedAt: number, listenedSec: number): Promise<number | null> {
    const id = await saved;
    if (id === null) return null;
    try {
      const recorded = await this.api.playCounted(id, startedAt, listenedSec * 1000);
      this.onChanged();
      return recorded.historyId;
    } catch (e) {
      console.error("Couldn't record the play:", e);
      return null;
    }
  }

  private async sync(history: Promise<number | null>, listenedSec: number, completed: boolean) {
    const id = await history;
    if (id === null) return;
    try {
      await this.api.historyUpdate(id, listenedSec * 1000, completed);
      if (completed) this.onChanged();
    } catch (e) {
      console.error("Couldn't update listening history:", e);
    }
  }
}
