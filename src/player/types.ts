import type { SourceErrorCode, SourceTrack } from "../sources";

/** What the player can be doing. "ready" = loaded and paused. */
export type PlayerStatus = "idle" | "loading" | "ready" | "playing" | "error";

export interface PlayerError {
  /** Source codes for resolve failures; "media" when the file itself won't play. */
  code: SourceErrorCode | "media";
  message: string;
}

export interface PlayerState {
  track: SourceTrack | null;
  status: PlayerStatus;
  positionSec: number;
  durationSec: number;
  volume: number; // 0..1
  muted: boolean;
  error: PlayerError | null;
  /** Playing, but waiting for more audio data (e.g. after seeking ahead of the download). */
  buffering: boolean;
  /** How far audio is available from the current position, in seconds (for the seek bar). */
  bufferedSec: number;
  /** Changes on every load, even of the same track: tells separate plays apart. */
  playId: number;
}

/** The playback contract the UI depends on. */
export interface Player {
  load(track: SourceTrack): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionSec: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
}

/** Turns a track into something the media element can play. */
export interface AudioResolver {
  /** `cached`: served from a previously downloaded file. */
  resolve(track: SourceTrack): Promise<{ url: string; cached: boolean }>;
  /** Discards the cached copy (it failed to play) so the next resolve downloads it again. */
  invalidate?(track: SourceTrack): Promise<void>;
}

/** The subset of HTMLMediaElement the player uses; lets tests supply a fake. */
export interface MediaElement extends EventTarget {
  src: string;
  currentTime: number;
  readonly duration: number;
  volume: number;
  muted: boolean;
  readonly error: { code: number } | null;
  readonly buffered: { readonly length: number; start(index: number): number; end(index: number): number };
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  /**
   * Android (gapless, crossfade): the native player already moved on to this song (`key`:
   * source:id). Takes it over instead of loading it again; false when it hasn't.
   */
  takeOver?(key: string): boolean;
}
