import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { toSourceError } from "../sources/tauriSource";
import type { SourceTrack } from "../sources/types";

/**
 * "Show video": the playing song's video, muted, kept in step with the audio. The audio
 * never changes (it keeps playing from the cache or its download, in the background too);
 * the video is only a picture over it, streamed while shown and dropped when hidden.
 */

/** What the local server hands back for a track's video (mirrors Rust VideoStream). */
export interface VideoStream {
  url: string;
  mime: string;
  width: number | null;
  height: number | null;
}

export const getVideo = async (track: SourceTrack): Promise<VideoStream> => {
  try {
    return await invoke<VideoStream>("player_video", { track });
  } catch (e) {
    throw toSourceError(e);
  }
};

/** Video further than this from the audio is moved to it (smaller drifts aren't visible). */
export const MAX_DRIFT_SEC = 0.6;
/** A seek lands this far ahead while playing, so the video arrives in step after loading. */
const SEEK_LEAD_SEC = 0.25;

export interface VideoClock {
  currentTime: number;
  paused: boolean;
  /** The video is loading a new position (don't move it again meanwhile). */
  seeking: boolean;
}

export interface SyncAction {
  seekTo?: number;
  play?: boolean;
  pause?: boolean;
}

/** How to bring the video in step with the audio: play/pause like it, and jump if it drifted. */
export function syncVideo(video: VideoClock, audio: { positionSec: number; playing: boolean }): SyncAction {
  const action: SyncAction = {};
  if (audio.playing && video.paused) action.play = true;
  if (!audio.playing && !video.paused) action.pause = true;
  if (!video.seeking && Math.abs(video.currentTime - audio.positionSec) > MAX_DRIFT_SEC) {
    action.seekTo = audio.positionSec + (audio.playing ? SEEK_LEAD_SEC : 0);
  }
  return action;
}

/** Whether the video is shown: kept across songs until switched back to audio only. */
let shown = false;
const listeners = new Set<() => void>();

export const videoMode = {
  get: () => shown,
  set(on: boolean) {
    if (on === shown) return;
    shown = on;
    listeners.forEach((l) => l());
  },
  toggle: () => videoMode.set(!shown),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useVideoMode() {
  return useSyncExternalStore(videoMode.subscribe, videoMode.get);
}
