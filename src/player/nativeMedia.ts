import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MediaSessionLike, MetadataInit } from "../system/mediaSession";
import type { MediaElement } from "./types";

/**
 * Android playback: a native player (ExoPlayer in a media service, see PlayerPlugin.kt)
 * behind the same MediaElement interface the WebView's <audio> provides on desktop, so
 * AudioPlayer works unchanged. Native state arrives as events and is replayed as the
 * media element events AudioPlayer listens to.
 */

/** One native event (PlayerPlugin.kt). Times are in milliseconds. */
export interface NativeEvent {
  type: "state" | "time" | "error" | "action" | "network" | "device" | "advanced";
  seq?: number;
  /** 1 idle, 2 buffering, 3 ready, 4 ended. */
  state?: number;
  playWhenReady?: boolean;
  playing?: boolean;
  position?: number;
  duration?: number;
  buffered?: number;
  message?: string;
  /** For "action": a transport button pressed outside the app ("nexttrack", "previoustrack"). */
  action?: string;
  /** How long the sound has been silent (with Trim silence on; 0 otherwise). */
  silentMs?: number;
  /** For "network": the network now in use is metered (mobile data). */
  metered?: boolean;
  /** For "device": what connected ("wired" headphones, or "bluetooth": car, speaker, earbuds). */
  kind?: "wired" | "bluetooth";
  /** For "advanced": which prepared next song the player moved on to. */
  token?: string;
}

/** Trim silence: a song's end counts as reached after this much silence near its end. */
export const SILENT_END_MS = 2000;

/** Near the end: the last 30 seconds, or the last 15% of a long song. */
export function silentEnd(positionSec: number, lengthSec: number, silentMs: number): boolean {
  if (silentMs < SILENT_END_MS || !(lengthSec > 0)) return false;
  const left = lengthSec - positionSec;
  return left > 1.5 && left <= Math.max(30, lengthSec * 0.15);
}

export interface NativeBridge {
  call(command: string, args?: Record<string, unknown>): Promise<unknown>;
  onEvent(listener: (event: NativeEvent) => void): void;
}

/** Commands run in order (a stop must never overtake the load after it). */
export function tauriBridge(): NativeBridge {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    call(command, args = {}) {
      const result = chain.then(() => invoke("native_player", { command, args }));
      chain = result.catch(() => {});
      return result;
    },
    onEvent(listener) {
      void listen<{ events: NativeEvent[] }>("native-player", (e) => e.payload.events.forEach(listener));
    },
  };
}

/** How long the session survives with nothing loaded (resolving the next song takes seconds). */
const UNLOAD_DELAY_MS = 30_000;

const READY = 3;
const BUFFERING = 2;
const ENDED = 4;

export class NativeMediaElement extends EventTarget implements MediaElement {
  /** Trim silence (Settings > Playback): a song's silent end counts as its end. */
  trimSilentEnd = false;
  private url = "";
  /** Which load the native events belong to. */
  private seq = 0;
  private position = 0;
  private length = NaN;
  private bufferedEnd = 0;
  private vol = 1;
  private mute = false;
  private failure: { code: number } | null = null;
  private ready = false;
  private ended = false;
  private wasPlaying = false;
  private wasPlayWhenReady = false;
  /** After a seek, ignore older positions until the player reports the new one. */
  private seekingTo: number | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;
  /** The next song, told to the player ahead of time (gapless, crossfade); `advanced` once it plays. */
  private handover: { token: string; key: string; url: string; advanced: boolean } | null = null;
  private handovers = 0;

  constructor(private readonly bridge: NativeBridge) {
    super();
    bridge.onEvent((e) => this.handle(e));
  }

  get src() {
    return this.url;
  }
  set src(url: string) {
    clearTimeout(this.stopTimer);
    this.reset();
    this.url = url;
    if (url) void this.send("load", { url, seq: this.seq, startMs: 0 });
  }

  get currentTime() {
    return this.position;
  }
  set currentTime(sec: number) {
    this.position = sec;
    this.seekingTo = sec;
    void this.send("seek", { ms: Math.round(sec * 1000) });
  }

  get duration() {
    return this.length;
  }

  get volume() {
    return this.vol;
  }
  set volume(v: number) {
    this.vol = v;
    void this.send("volume", { volume: this.mute ? 0 : v });
  }

  get muted() {
    return this.mute;
  }
  set muted(m: boolean) {
    this.mute = m;
    void this.send("volume", { volume: m ? 0 : this.vol });
  }

  get error() {
    return this.failure;
  }

  get buffered() {
    const end = this.bufferedEnd;
    // One range: from the start to what the player has buffered.
    return { length: end > 0 ? 1 : 0, start: (_index: number) => 0, end: (_index: number) => end };
  }

  async play() {
    // Already playing (a song handed over to, which started before its load finished): say so
    // again, as the load in between counted it as paused.
    if (this.wasPlaying) {
      this.fire("play");
      this.fire("playing");
    }
    await this.bridge.call("play");
  }

  pause() {
    if (this.handover?.advanced) return; // the song being handed over to plays on
    void this.send("pause");
  }

  /** Tells the player the next song ahead of time: gapless (`fadeMs` 0) or crossfading into it. */
  prepareNext(next: { key: string; url: string; fadeMs: number; title: string; artist: string | null; album: string | null; artworkUrl: string | null }) {
    const token = `h${++this.handovers}`;
    this.handover = { token, key: next.key, url: next.url, advanced: false };
    void this.send("next", { url: next.url, token, fadeMs: next.fadeMs, title: next.title, artist: next.artist, album: next.album, artworkUrl: next.artworkUrl });
  }

  /** The next song told ahead of time isn't coming after all. */
  cancelNext() {
    if (!this.handover || this.handover.advanced) return;
    this.handover = null;
    void this.send("cancelNext");
  }

  /** The key of the next song told ahead of time (until it plays or is cancelled). */
  get preparedNext() {
    return this.handover && !this.handover.advanced ? this.handover.key : null;
  }

  takeOver(key: string): boolean {
    const h = this.handover;
    this.handover = null;
    if (!h) return false;
    if (!h.advanced) {
      void this.send("cancelNext");
      return false;
    }
    if (h.key !== key) return false; // it plays something else: the load that follows replaces it
    clearTimeout(this.stopTimer);
    this.reset();
    this.url = h.url;
    void this.send("adopt", { seq: this.seq });
    return true;
  }

  /**
   * With no source: unload (AudioPlayer detaches the current song this way, also between
   * songs). Stopping is delayed: an empty player ends the media session, and Android won't
   * let a background app start one again, so the next song couldn't play with the screen off.
   */
  load() {
    if (this.url || this.handover?.advanced) return;
    clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => void this.send("stop"), UNLOAD_DELAY_MS);
  }

  removeAttribute(name: string) {
    if (name === "src") {
      this.reset();
      this.url = "";
    }
  }

  private reset() {
    this.seq++;
    this.position = 0;
    this.length = NaN;
    this.bufferedEnd = 0;
    this.failure = null;
    this.ready = this.ended = this.wasPlaying = this.wasPlayWhenReady = false;
    this.seekingTo = null;
  }

  private send(command: string, args?: Record<string, unknown>) {
    return this.bridge.call(command, args).catch((e) => console.warn(`player ${command} failed:`, e));
  }

  private fire(type: string) {
    this.dispatchEvent(new Event(type));
  }

  private handle(e: NativeEvent) {
    if (e.type === "advanced") {
      // The player moved on to the next song by itself: this one has ended (the queue moves
      // on, and its load of that song takes it over).
      if (!this.handover || e.token !== this.handover.token) return;
      this.handover.advanced = true;
      if (!this.ended) {
        this.ended = true;
        this.fire("ended");
      }
      return;
    }
    if (this.handover?.advanced) return; // the next song's events, until it's taken over
    if (e.type === "action" || e.seq !== this.seq || !this.url) return;
    if (e.type === "error") {
      this.failure = { code: 2 };
      console.warn("native playback error:", e.message);
      this.fire("error");
      return;
    }
    if (e.position !== undefined) {
      const sec = e.position / 1000;
      // A report from before the seek landed would make the seek bar jump back.
      if (this.seekingTo === null || Math.abs(sec - this.seekingTo) < 1.5) {
        this.seekingTo = null;
        this.position = sec;
      }
    }
    if (e.buffered !== undefined) this.bufferedEnd = e.buffered / 1000;
    if (e.duration !== undefined && e.duration > 0 && e.duration / 1000 !== this.length) {
      this.length = e.duration / 1000;
      this.fire("durationchange");
    }
    // The rest of the song is silence: on to the next one.
    if (this.trimSilentEnd && !this.ended && e.playing && silentEnd(this.position, this.length, e.silentMs ?? 0)) {
      this.ended = true;
      this.fire("ended");
      return;
    }
    if (e.type === "state") {
      if (e.state === READY && !this.ready) {
        this.ready = true;
        this.fire("canplay");
      }
      if (e.playing && !this.wasPlaying) {
        this.fire("play");
        this.fire("playing");
      }
      if (e.state === BUFFERING && e.playWhenReady) this.fire("waiting");
      if (this.wasPlayWhenReady && !e.playWhenReady) this.fire("pause");
      if (e.state === ENDED && !this.ended) {
        this.ended = true;
        this.fire("ended");
      }
      this.wasPlaying = !!e.playing;
      this.wasPlayWhenReady = !!e.playWhenReady;
    }
    this.fire("progress");
    this.fire("timeupdate");
  }
}

/**
 * The media session (notification, lock screen, headset) as connectMediaSession expects it:
 * metadata goes to the native session; next/previous pressed there come back as actions.
 * Play/pause/seek from those controls go straight to the native player.
 */
export function nativeMediaSession(bridge: NativeBridge): MediaSessionLike {
  const handlers = new Map<string, (details: { seekTime?: number; seekOffset?: number }) => void>();
  bridge.onEvent((e) => {
    if (e.type === "action" && e.action) handlers.get(e.action)?.({});
  });
  let metadata: unknown = null;
  return {
    get metadata() {
      return metadata;
    },
    set metadata(value: unknown) {
      metadata = value;
      const m = value as MetadataInit | null;
      void bridge
        .call("metadata", {
          title: m?.title ?? null,
          artist: m?.artist || null,
          album: m?.album || null,
          artworkUrl: m?.artwork[0]?.src ?? null,
        })
        .catch(() => {});
    },
    playbackState: "none",
    setActionHandler(action, handler) {
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
    },
  };
}
