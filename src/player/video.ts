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

/**
 * Video further than this from the audio jumps to it. A jump makes the video load again
 * (a visible stall), so smaller drifts are evened out by playing the video a little faster or
 * slower instead, which can't be seen.
 */
export const MAX_DRIFT_SEC = 1;
/** Closer than this is in step (lips and beats look right). */
export const IN_STEP_SEC = 0.06;
/** How much faster or slower the video may play while catching up. */
const MAX_RATE_CHANGE = 0.1;
/** A seek lands this far ahead while playing, so the video arrives in step after loading. */
const SEEK_LEAD_SEC = 0.25;

export interface VideoClock {
  currentTime: number;
  paused: boolean;
  /** The video is loading a new position (don't move it again meanwhile). */
  seeking: boolean;
  playbackRate: number;
}

export interface SyncAction {
  seekTo?: number;
  play?: boolean;
  pause?: boolean;
  /** Play the video at this speed (1: normal) to catch up with the audio smoothly. */
  rate?: number;
}

/** How to bring the video in step with the audio: play/pause like it, even out small drifts, jump if far off. */
export function syncVideo(video: VideoClock, audio: { positionSec: number; playing: boolean; speed?: number }): SyncAction {
  // The audio's own speed (sound effects): the video plays at it, and evens out drifts around it.
  const speed = audio.speed ?? 1;
  const action: SyncAction = {};
  if (audio.playing && video.paused) action.play = true;
  if (!audio.playing && !video.paused) action.pause = true;
  if (video.seeking) return action;
  const ahead = video.currentTime - audio.positionSec;
  let rate = speed;
  if (Math.abs(ahead) > MAX_DRIFT_SEC) {
    action.seekTo = audio.positionSec + (audio.playing ? SEEK_LEAD_SEC : 0);
  } else if (!audio.playing) {
    if (Math.abs(ahead) > IN_STEP_SEC) action.seekTo = audio.positionSec; // paused: a jump can't be seen as a stall
  } else if (Math.abs(ahead) > IN_STEP_SEC) {
    // Ahead: a little slower; behind: a little faster. Half a second off is made up in about five.
    rate = speed * Math.min(1 + MAX_RATE_CHANGE, Math.max(1 - MAX_RATE_CHANGE, 1 - ahead * 0.2));
  }
  if (Math.abs(rate - video.playbackRate) > 0.005) action.rate = Math.round(rate * 1000) / 1000;
  return action;
}

/**
 * Where the audio is now. Its position arrives a few times a second (Android: twice), so in
 * between it's worked out from the time since the last one, while playing.
 */
export function createAudioClock(now: () => number = () => performance.now()) {
  let last = { positionSec: Number.NaN, at: 0 };
  return (audio: { positionSec: number; playing: boolean; speed?: number }): number => {
    if (audio.positionSec !== last.positionSec) last = { positionSec: audio.positionSec, at: now() };
    if (!audio.playing) return audio.positionSec;
    // At most two seconds on: longer without news means the position is stuck (buffering).
    return audio.positionSec + Math.min(2, (now() - last.at) / 1000) * (audio.speed ?? 1);
  };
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
