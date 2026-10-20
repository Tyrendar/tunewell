import { invoke } from "@tauri-apps/api/core";
import type { PlayerState } from "./types";

/**
 * SponsorBlock: skips the parts of a video people marked as sponsor reads, self-promotion,
 * "subscribe" reminders or (in music videos) non-music. After each skip, "Play it" is
 * offered for a moment: it goes back to where the skip started and plays that part.
 */

/** A part to skip (mirrors Rust SkipSegment). Seconds. */
export interface SkipSegment {
  start: number;
  end: number;
  category: string;
  /** Length of the upload the part was marked on, if known. */
  videoDuration: number | null;
}

/** How long "Play it" stays after a skip. */
export const UNDO_WINDOW_MS = 2000;
/** Parts shorter than this aren't worth a jump. */
const MIN_LENGTH_SEC = 1;
/** Near the end of a part, there's nothing left to skip. */
const END_MARGIN_SEC = 0.5;
/** Marked on an upload this much longer or shorter than the playing one: a different cut, positions won't match. */
const DURATION_TOLERANCE_SEC = 3;

export const CATEGORY_NAMES: Record<string, string> = {
  sponsor: "sponsor",
  selfpromo: "self-promotion",
  interaction: "subscribe reminder",
  music_offtopic: "non-music part",
};

/** The part to skip at this position, if any (`played`: parts the person chose to hear). */
export function skipAt(segments: SkipSegment[], positionSec: number, durationSec: number, played: Set<number>): number | null {
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (played.has(i) || s.end - s.start < MIN_LENGTH_SEC) continue;
    if (s.videoDuration !== null && durationSec > 0 && Math.abs(s.videoDuration - durationSec) > DURATION_TOLERANCE_SEC) continue;
    if (positionSec >= s.start && positionSec < s.end - END_MARGIN_SEC) return i;
  }
  return null;
}

export interface SkipNotice {
  category: string;
  /** Where the skipped part starts ("Play it" goes back here). */
  from: number;
  /** Until when "Play it" is offered (ms). */
  until: number;
}

interface SkipPlayer {
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  seek(positionSec: number): Promise<void>;
}

export interface SponsorBlockDeps {
  player: SkipPlayer;
  segments(sourceId: string): Promise<SkipSegment[]>;
  enabled(): boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export function createSponsorBlock(deps: SponsorBlockDeps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  /** Segments per song, for the session (offline: the song simply isn't skipped). */
  const known = new Map<string, SkipSegment[]>();
  let playId = -1;
  let sourceId: string | null = null;
  let segments: SkipSegment[] = [];
  let played = new Set<number>();
  let notice: SkipNotice | null = null;
  let noticeIndex = -1;
  let timer: unknown = null;
  const listeners = new Set<() => void>();
  const setNotice = (next: SkipNotice | null) => {
    notice = next;
    listeners.forEach((l) => l());
  };

  const load = (id: string) => {
    const kept = known.get(id);
    if (kept) {
      segments = kept;
      return;
    }
    deps.segments(id).then(
      (found) => {
        known.set(id, found);
        if (sourceId === id) segments = found;
      },
      () => {}, // no SponsorBlock (offline, blocked): play everything
    );
  };

  const onPlayer = () => {
    const s = deps.player.getState();
    if (s.playId !== playId) {
      // Another song (or the same one again): its own parts, all skippable again.
      playId = s.playId;
      sourceId = s.track?.sourceId ?? null;
      segments = [];
      played = new Set();
      if (notice) setNotice(null);
      if (sourceId && s.track?.source === "youtube") load(sourceId);
      return;
    }
    if (!deps.enabled() || segments.length === 0 || (s.status !== "playing" && s.status !== "ready")) return;
    const i = skipAt(segments, s.positionSec, s.durationSec, played);
    if (i === null) return;
    const part = segments[i];
    played.add(i); // skipped once per play: seeking back into it later plays it
    void deps.player.seek(part.end);
    noticeIndex = i;
    setNotice({ category: CATEGORY_NAMES[part.category] ?? part.category, from: part.start, until: now() + UNDO_WINDOW_MS });
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      setNotice(null);
    }, UNDO_WINDOW_MS);
  };

  return {
    start() {
      onPlayer();
      return deps.player.subscribe(onPlayer);
    },
    getNotice: () => notice,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** "Play it": back to where the skip started; that part plays this time. */
    playSkipped() {
      if (!notice || now() > notice.until || noticeIndex < 0) return;
      played.add(noticeIndex);
      void deps.player.seek(notice.from);
      if (timer !== null) clearTimer(timer);
      timer = null;
      setNotice(null);
    },
  };
}

export type SponsorBlock = ReturnType<typeof createSponsorBlock>;

export const fetchSkipSegments = (sourceId: string) => invoke<SkipSegment[]>("player_skip_segments", { sourceId });
