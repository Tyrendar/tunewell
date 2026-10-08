import { artworkFor } from "../lib/artwork";
import type { PlayerState } from "../player/types";

/** The parts of navigator.mediaSession used here (a fake in tests). */
export interface MediaSessionLike {
  metadata: unknown;
  playbackState: "none" | "paused" | "playing";
  setActionHandler(action: string, handler: ((details: { seekTime?: number; seekOffset?: number }) => void) | null): void;
  setPositionState?(state?: { duration: number; position: number; playbackRate: number }): void;
}

export interface MetadataInit {
  title: string;
  artist: string;
  album: string;
  artwork: { src: string; sizes: string }[];
}

interface Controls {
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionSec: number): Promise<void>;
  next(): void;
  previous(): void;
}

const SKIP_SEC = 10;

/**
 * Tells the system what's playing (Windows media flyout, lock screen, media keys)
 * and lets it control playback. Anything the system doesn't support is skipped.
 */
export function connectMediaSession(
  session: MediaSessionLike,
  controls: Controls,
  makeMetadata: (init: MetadataInit) => unknown,
): () => void {
  const handlers: [string, (d: { seekTime?: number; seekOffset?: number }) => void][] = [
    ["play", () => void controls.play()],
    ["pause", () => void controls.pause()],
    ["stop", () => void controls.pause()],
    ["nexttrack", () => controls.next()],
    ["previoustrack", () => controls.previous()],
    ["seekto", (d) => d.seekTime !== undefined && void controls.seek(d.seekTime)],
    ["seekforward", (d) => void controls.seek(controls.getState().positionSec + (d.seekOffset ?? SKIP_SEC))],
    ["seekbackward", (d) => void controls.seek(controls.getState().positionSec - (d.seekOffset ?? SKIP_SEC))],
  ];
  for (const [action, handler] of handlers) {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // This action isn't supported here; the others still work.
    }
  }

  let shownPlayId = -1;
  const update = () => {
    const s = controls.getState();
    if (!s.track) {
      session.metadata = null;
      session.playbackState = "none";
      shownPlayId = -1;
      return;
    }
    if (s.playId !== shownPlayId) {
      shownPlayId = s.playId;
      const { url: large } = artworkFor(s.track, "large");
      const { url: small } = artworkFor(s.track, "small");
      const artwork = [
        ...(large ? [{ src: large, sizes: "544x544" }] : []),
        ...(small && small !== large ? [{ src: small, sizes: "120x120" }] : []),
      ];
      try {
        session.metadata = makeMetadata({
          title: s.track.title,
          artist: s.track.artist ?? "",
          album: s.track.album ?? "",
          artwork,
        });
      } catch {
        session.metadata = null;
      }
    }
    session.playbackState = s.status === "playing" ? "playing" : "paused";
    if (s.durationSec > 0 && session.setPositionState) {
      try {
        session.setPositionState({
          duration: s.durationSec,
          position: Math.min(Math.max(0, s.positionSec), s.durationSec),
          playbackRate: 1,
        });
      } catch {
        // Some systems reject position updates; the rest still works.
      }
    }
  };
  update();
  return controls.subscribe(update);
}
