import { SourceError } from "../sources";
import type { SourceTrack } from "../sources";
import type { AudioResolver, MediaElement, Player, PlayerError, PlayerState } from "./types";
import { errorMessage } from "../lib/errors";

const INITIAL: PlayerState = {
  track: null,
  status: "idle",
  positionSec: 0,
  durationSec: 0,
  volume: 0.8,
  muted: false,
  error: null,
  buffering: false,
  bufferedSec: 0,
  playId: 0,
};

// HTMLMediaElement error codes.
const MEDIA_MESSAGES: Record<number, string> = {
  1: "Playback was interrupted.",
  2: "The audio file couldn't be read.",
  3: "The audio file couldn't be decoded.",
  4: "This audio format isn't supported.",
};

/**
 * Plays tracks through a media element. Owns all playback state; the UI only
 * subscribes and calls methods. Guarantees:
 *  - only the most recent load() can change what's playing;
 *  - events from a previous track never leak into the current one;
 *  - every load ends in "ready"/"playing" or "error" (never stuck in "loading").
 */
export class AudioPlayer implements Player {
  private state: PlayerState = INITIAL;
  private listeners = new Set<() => void>();
  private endedListeners = new Set<() => void>();
  private loadId = 0;
  /** True once the current track's file is attached; gates media events. */
  private mediaActive = false;
  /** The current file came from the cache and may be repaired once by re-downloading. */
  private canRepair = false;
  /** A song shown and ready, but not loaded yet (restored after a restart). Play loads it. */
  private cued: { track: SourceTrack; positionSec: number } | null = null;

  constructor(
    private readonly media: MediaElement,
    private readonly resolver: AudioResolver,
    /** Give up if no audio data arrives for this long (slow-but-moving loads keep going). */
    private readonly stallTimeoutMs = 15_000,
  ) {
    media.volume = INITIAL.volume;
    const on = (type: string, handler: () => void) =>
      media.addEventListener(type, () => {
        if (this.mediaActive) handler();
      });
    on("timeupdate", () => {
      this.set({ positionSec: media.currentTime });
      this.updateBuffered();
    });
    on("progress", () => this.updateBuffered());
    on("waiting", () => {
      if (this.state.status === "playing") this.set({ buffering: true });
    });
    on("playing", () => this.set({ buffering: false }));
    on("durationchange", () => this.updateDuration());
    on("play", () => this.set({ status: "playing" }));
    on("pause", () => {
      if (this.state.status === "playing") this.set({ status: "ready" });
    });
    on("ended", () => {
      this.set({ status: "ready", buffering: false, positionSec: this.state.durationSec });
      this.endedListeners.forEach((l) => l());
    });
    on("error", () => {
      if (this.canRepair && this.state.track) {
        void this.repair(this.state.track);
        return;
      }
      this.fail(mediaError(media));
    });
  }

  getState = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Called when a track plays to its end (the queue uses this to move on). */
  onEnded = (listener: () => void) => {
    this.endedListeners.add(listener);
    return () => {
      this.endedListeners.delete(listener);
    };
  };

  /** Where a song starts when loaded (Android: episodes carry on where you left off); none: the beginning. */
  startAt: ((track: SourceTrack) => number) | null = null;

  load = (track: SourceTrack, autoplay = true): Promise<void> => this.loadTrack(track, autoplay, false, this.startAt?.(track) ?? 0);

  /**
   * Shows a song at a position without loading it (e.g. restored after a restart):
   * nothing is fetched until play, so starting offline doesn't produce an error.
   */
  cue = (track: SourceTrack, positionSec = 0): void => {
    const id = ++this.loadId;
    this.canRepair = false;
    this.detachMedia();
    const durationSec = (track.durationMs ?? 0) / 1000;
    const start = Math.max(0, durationSec > 0 ? Math.min(positionSec, durationSec) : positionSec);
    this.cued = { track, positionSec: start };
    this.set({
      track,
      status: "ready",
      positionSec: start,
      durationSec,
      error: null,
      buffering: false,
      bufferedSec: 0,
      playId: id,
    });
  };

  /** A cached file failed: drop it and load the song again, downloaded fresh (only once). */
  private async repair(track: SourceTrack) {
    this.canRepair = false;
    this.detachMedia();
    this.set({ status: "loading", error: null });
    try {
      await this.resolver.invalidate?.(track);
    } catch {
      // Couldn't delete it: the reload below will still try, and report if it fails.
    }
    await this.loadTrack(track, true, true);
  }

  private async loadTrack(track: SourceTrack, autoplay: boolean, repaired: boolean, startAtSec = 0): Promise<void> {
    const id = ++this.loadId;
    this.canRepair = false;
    this.cued = null;
    this.detachMedia();
    this.set({
      track,
      status: "loading",
      positionSec: startAtSec,
      durationSec: (track.durationMs ?? 0) / 1000,
      error: null,
      buffering: false,
      bufferedSec: 0,
      playId: id,
    });

    // Android (gapless, crossfade): the player may already be playing it.
    const adopted = startAtSec === 0 && !repaired && this.media.takeOver?.(`${track.source}:${track.sourceId}`) === true;
    if (adopted) {
      this.mediaActive = true;
    } else {
      let url: string;
      try {
        const resolved = await this.resolver.resolve(track);
        url = resolved.url;
        this.canRepair = resolved.cached && !repaired && this.resolver.invalidate !== undefined;
      } catch (e) {
        if (id !== this.loadId) return;
        const error = toPlayerError(e);
        if (error.code === "superseded") return; // a newer load owns the player
        this.fail(error);
        return;
      }
      if (id !== this.loadId) return;

      this.mediaActive = true;
      this.media.src = url;
    }
    const outcome = await this.waitUntilPlayable();
    if (id !== this.loadId) return;
    if (outcome === "timeout") {
      this.fail({ code: "timeout", message: "The audio stopped arriving." });
      return;
    }
    if (outcome === "error") return; // the error event already handled it (failed, or repairing)

    this.updateDuration();
    if (startAtSec > 0) {
      const target = Math.min(startAtSec, Math.max(0, this.state.durationSec - 1));
      this.media.currentTime = target;
      this.set({ positionSec: target });
    }
    this.set({ status: "ready" });
    if (autoplay) await this.play();
  }

  /** Loads the current track again (e.g. after an error). */
  retry = async (): Promise<void> => {
    if (this.state.track) await this.load(this.state.track);
  };

  play = async (): Promise<void> => {
    if (this.cued) {
      const { track, positionSec } = this.cued;
      return this.loadTrack(track, true, false, positionSec);
    }
    if (!this.mediaActive || this.state.status === "loading" || this.state.status === "error") return;
    try {
      await this.media.play();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return; // interrupted by a newer load/pause
      this.fail({ code: "media", message: `Playback failed: ${errorMessage(e)}` });
    }
  };

  pause = async (): Promise<void> => {
    this.media.pause();
  };

  togglePlay = async (): Promise<void> => {
    if (this.state.status === "playing") await this.pause();
    else if (this.state.status === "error") await this.retry();
    else await this.play();
  };

  seek = async (positionSec: number): Promise<void> => {
    if (this.cued) {
      const max = this.state.durationSec || positionSec;
      this.cued.positionSec = Math.max(0, Math.min(positionSec, max));
      this.set({ positionSec: this.cued.positionSec });
      return;
    }
    if (!this.mediaActive || this.state.status === "loading") return;
    const max = this.state.durationSec || positionSec;
    const target = Math.max(0, Math.min(positionSec, max));
    this.media.currentTime = target;
    this.set({ positionSec: target }); // don't wait for timeupdate: the slider should not jump back
  };

  setVolume = async (volume: number): Promise<void> => {
    const v = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : this.state.volume;
    this.media.volume = v;
    this.media.muted = false;
    this.set({ volume: v, muted: false });
  };

  toggleMute = async (): Promise<void> => {
    const muted = !this.state.muted;
    this.media.muted = muted;
    this.set({ muted });
  };

  private set(patch: Partial<PlayerState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  private fail(error: PlayerError) {
    this.detachMedia();
    this.set({ status: "error", error, buffering: false });
  }

  /** Stops and unloads the current file so its events can't affect what comes next. */
  private detachMedia() {
    this.mediaActive = false;
    this.media.pause();
    this.media.removeAttribute("src");
    this.media.load();
  }

  /** End of the buffered range that contains the current position (0 if none). */
  private updateBuffered() {
    const { buffered, currentTime } = this.media;
    let end = 0;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= currentTime + 0.5 && currentTime <= buffered.end(i)) end = buffered.end(i);
    }
    if (end !== this.state.bufferedSec) this.set({ bufferedSec: end });
  }

  private updateDuration() {
    const d = this.media.duration;
    if (Number.isFinite(d) && d > 0) this.set({ durationSec: d });
  }

  /** Resolves once playable; times out only when data stops arriving, not when it's merely slow. */
  private waitUntilPlayable(): Promise<"ready" | "error" | "timeout"> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish("timeout"), this.stallTimeoutMs);
      };
      const finish = (result: "ready" | "error" | "timeout") => {
        clearTimeout(timer);
        this.media.removeEventListener("canplay", onReady);
        this.media.removeEventListener("error", onError);
        this.media.removeEventListener("progress", arm);
        resolve(result);
      };
      const onReady = () => finish("ready");
      const onError = () => finish("error");
      this.media.addEventListener("canplay", onReady);
      this.media.addEventListener("error", onError);
      this.media.addEventListener("progress", arm); // fired as data arrives
      arm();
    });
  }
}

function mediaError(media: MediaElement): PlayerError {
  const code = media.error?.code ?? 0;
  return { code: "media", message: MEDIA_MESSAGES[code] ?? "The audio couldn't be played." };
}

function toPlayerError(e: unknown): PlayerError {
  if (e instanceof SourceError) return { code: e.code, message: e.message };
  return { code: "source", message: errorMessage(e) };
}
