import { useSyncExternalStore } from "react";
import type { FxOutput } from "../audio/audioFx";
import { platform } from "../platform";
import { AudioPlayer } from "./AudioPlayer";
import { NativeMediaElement, nativeMediaSession, tauriBridge } from "./nativeMedia";
import { tauriResolver } from "./tauriResolver";
import type { MediaElement, PlayerState } from "./types";

/** Android plays natively (keeps playing in the background, with media controls). */
const nativeBridge = platform.isAndroid ? tauriBridge() : null;

/** The app's single player. The audio element lives outside React, so navigation never interrupts it. */
function createMedia(): MediaElement {
  if (nativeBridge) return new NativeMediaElement(nativeBridge);
  const audio = new Audio();
  audio.preload = "auto";
  return audio;
}
const media = createMedia();
export const player = new AudioPlayer(media, tauriResolver);

/** Android: the native player's element (Trim silence follows the song's end there); null elsewhere. */
export const nativeElement = media instanceof NativeMediaElement ? media : null;

/** Android: whether the network is metered (mobile data), and its changes; null elsewhere. */
export const networkWatch = nativeBridge
  ? {
      metered: () => nativeBridge.call("network").then((r) => !!(r as { metered?: boolean } | null)?.metered),
      onChange: (listener: (metered: boolean) => void) =>
        nativeBridge.onEvent((e) => {
          if (e.type === "network") listener(!!e.metered);
        }),
    }
  : null;

/** Android: headphones or a Bluetooth device connected (wired, or bluetooth); null elsewhere. */
export const deviceWatch = nativeBridge
  ? (listener: (kind: "wired" | "bluetooth") => void) =>
      nativeBridge.onEvent((e) => {
        if (e.type === "device" && e.kind) listener(e.kind);
      })
  : null;

/** Android: where Trim silence goes (the native player's audio chain); null elsewhere. */
export const trimOutput: ((enabled: boolean) => Promise<unknown>) | null =
  __EQUALIZER__ && nativeBridge ? (enabled) => nativeBridge.call("trim", { enabled }) : null;

/** Android: where the equalizer's settings go (the native player's audio engine); null elsewhere. */
export const fxOutput: FxOutput | null =
  __EQUALIZER__ && nativeBridge ? (config) => nativeBridge.call("fx", { config: JSON.stringify(config) }) : null;

/** Android: where speed, pitch, reverb and vocal removal go (the native player); null elsewhere. */
export const soundOutput: ((settings: unknown) => Promise<unknown>) | null =
  __EQUALIZER__ && nativeBridge ? (settings) => nativeBridge.call("sound", { config: JSON.stringify(settings) }) : null;

/** Android's media session (notification, lock screen, headset); null elsewhere. */
export const nativeSession = nativeBridge ? nativeMediaSession(nativeBridge) : null;

/** Subscribes a component to player state. */
export function usePlayerState() {
  return useSyncExternalStore(player.subscribe, player.getState);
}

/** Player actions for the UI. */
export const playerActions = player;

/** The 10-second back / forward buttons skip this much. */
export const SKIP_SEC = 10;

/** Where `sec` back or forward (negative: back) lands, inside the song; null if nothing can be moved. */
export function skipTarget(s: Pick<PlayerState, "track" | "status" | "positionSec" | "durationSec">, sec: number): number | null {
  if (!s.track || (s.status !== "playing" && s.status !== "ready")) return null;
  // Not quite to the end: the song finishes playing rather than being cut off.
  const end = s.durationSec > 0 ? Math.max(0, s.durationSec - 0.5) : Infinity;
  return Math.min(Math.max(0, s.positionSec + sec), end);
}

/** Back or forward by `sec` (negative: back). */
export function skipBy(sec: number) {
  const target = skipTarget(player.getState(), sec);
  if (target !== null) void player.seek(target);
}
