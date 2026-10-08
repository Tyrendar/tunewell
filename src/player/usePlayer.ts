import { useSyncExternalStore } from "react";
import { platform } from "../platform";
import { AudioPlayer } from "./AudioPlayer";
import { NativeMediaElement, nativeMediaSession, tauriBridge } from "./nativeMedia";
import { tauriResolver } from "./tauriResolver";
import type { MediaElement } from "./types";

/** Android plays natively (keeps playing in the background, with media controls). */
const nativeBridge = platform.isAndroid ? tauriBridge() : null;

/** The app's single player. The audio element lives outside React, so navigation never interrupts it. */
function createMedia(): MediaElement {
  if (nativeBridge) return new NativeMediaElement(nativeBridge);
  const audio = new Audio();
  audio.preload = "auto";
  return audio;
}
export const player = new AudioPlayer(createMedia(), tauriResolver);

/** Android's media session (notification, lock screen, headset); null elsewhere. */
export const nativeSession = nativeBridge ? nativeMediaSession(nativeBridge) : null;

/** Subscribes a component to player state. */
export function usePlayerState() {
  return useSyncExternalStore(player.subscribe, player.getState);
}

/** Player actions for the UI. */
export const playerActions = player;
