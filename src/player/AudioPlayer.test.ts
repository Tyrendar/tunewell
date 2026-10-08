import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceError, type SourceTrack } from "../sources";
import { AudioPlayer } from "./AudioPlayer";
import type { AudioResolver, MediaElement } from "./types";

/** TimeRanges over a list of [start, end] pairs. */
class FakeTimeRanges {
  constructor(private readonly ranges: () => [number, number][]) {}
  get length() {
    return this.ranges().length;
  }
  start(i: number) {
    return this.ranges()[i][0];
  }
  end(i: number) {
    return this.ranges()[i][1];
  }
}

/** Minimal stand-in for an <audio> element: records calls, emits events on demand. */
class FakeMedia extends EventTarget implements MediaElement {
  src = "";
  currentTime = 0;
  duration = Number.NaN;
  volume = 1;
  muted = false;
  error: { code: number } | null = null;
  paused = true;
  playResult: Promise<void> | null = null;
  ranges: [number, number][] = [];
  readonly buffered = new FakeTimeRanges(() => this.ranges);

  play() {
    if (this.playResult) return this.playResult;
    this.paused = false;
    this.emit("play");
    return Promise.resolve();
  }
  pause() {
    if (!this.paused) {
      this.paused = true;
      this.emit("pause");
    }
  }
  load() {}
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  emit(type: string) {
    this.dispatchEvent(new Event(type));
  }
  becomePlayable(duration: number) {
    this.duration = duration;
    this.emit("durationchange");
    this.emit("canplay");
  }
  fail(code: number) {
    this.error = { code };
    this.emit("error");
  }
}

const track = (id: string, durationMs: number | null = 200_000): SourceTrack => ({
  source: "youtube",
  sourceId: id,
  title: `Title ${id}`,
  artist: "Artist",
  album: null,
  durationMs,
  artworkUrl: null,
  sourceUrl: null,
});

function controllableResolver() {
  const calls: { id: string; resolve: (url: string, cached?: boolean) => void; reject: (e: unknown) => void }[] = [];
  const invalidated: string[] = [];
  const resolver: AudioResolver = {
    resolve: (t) =>
      new Promise((resolve, reject) =>
        calls.push({ id: t.sourceId, resolve: (url, cached = false) => resolve({ url, cached }), reject }),
      ),
    invalidate: async (t) => void invalidated.push(t.sourceId),
  };
  return { resolver, calls, invalidated };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

function setup() {
  const media = new FakeMedia();
  const { resolver, calls, invalidated } = controllableResolver();
  const player = new AudioPlayer(media, resolver, 1000);
  return { media, calls, player, invalidated };
}

/** Loads a track and drives it to playing. */
async function playTrack(ctx: ReturnType<typeof setup>, id: string, duration = 200) {
  const done = ctx.player.load(track(id));
  await flush();
  ctx.calls.at(-1)!.resolve(`asset://${id}`);
  await flush();
  ctx.media.becomePlayable(duration);
  await done;
}

describe("AudioPlayer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a damaged cached file is deleted and the song re-downloaded, once", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("http://127.0.0.1:1/s/cached", true);
    await flush();
    ctx.media.fail(3); // can't decode the cached file
    await done;
    await flush();
    expect(ctx.invalidated).toEqual(["a"]);
    expect(ctx.player.getState()).toMatchObject({ status: "loading", error: null }); // no error flash
    expect(ctx.calls).toHaveLength(2);

    ctx.calls[1].resolve("http://127.0.0.1:1/s/fresh", false);
    await flush();
    ctx.media.becomePlayable(200);
    await flush();
    expect(ctx.player.getState().status).toBe("playing");
  });

  it("if the fresh copy fails too, it's an error (no repair loop)", async () => {
    const ctx = setup();
    void ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("http://127.0.0.1:1/s/cached", true);
    await flush();
    ctx.media.fail(3);
    await flush();
    await flush();
    ctx.calls[1].resolve("http://127.0.0.1:1/s/cached-again", true); // still bad
    await flush();
    ctx.media.fail(3);
    await flush();
    expect(ctx.invalidated).toEqual(["a"]);
    expect(ctx.player.getState()).toMatchObject({ status: "error", error: { code: "media" } });
  });

  it("a failing file that wasn't from the cache is an error straight away", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("http://127.0.0.1:1/s/stream", false);
    await flush();
    ctx.media.fail(3);
    await done;
    expect(ctx.invalidated).toEqual([]);
    expect(ctx.player.getState().status).toBe("error");
  });

  it("a cached file that breaks mid-song is repaired too", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("http://127.0.0.1:1/s/cached", true);
    await flush();
    ctx.media.becomePlayable(200);
    await done;
    expect(ctx.player.getState().status).toBe("playing");
    ctx.media.fail(2);
    await flush();
    expect(ctx.invalidated).toEqual(["a"]);
    expect(ctx.calls).toHaveLength(2);
  });

  it("a cued song shows at its position without loading anything", () => {
    const ctx = setup();
    ctx.player.cue(track("a"), 42);
    expect(ctx.calls).toHaveLength(0);
    expect(ctx.player.getState()).toMatchObject({ status: "ready", positionSec: 42, durationSec: 200 });
  });

  it("play loads a cued song and starts from its position", async () => {
    const ctx = setup();
    ctx.player.cue(track("a"), 42);
    void ctx.player.togglePlay();
    await flush();
    expect(ctx.calls).toHaveLength(1);
    ctx.calls[0].resolve("http://127.0.0.1:1/s/a");
    await flush();
    ctx.media.becomePlayable(200);
    await flush();
    expect(ctx.media.currentTime).toBe(42);
    expect(ctx.player.getState()).toMatchObject({ status: "playing", positionSec: 42 });
  });

  it("seeking a cued song moves where it will start", async () => {
    const ctx = setup();
    ctx.player.cue(track("a"), 42);
    await ctx.player.seek(100);
    expect(ctx.calls).toHaveLength(0);
    void ctx.player.play();
    await flush();
    ctx.calls[0].resolve("http://127.0.0.1:1/s/a");
    await flush();
    ctx.media.becomePlayable(200);
    await flush();
    expect(ctx.media.currentTime).toBe(100);
  });

  it("a cued position beyond the end is kept inside the song", () => {
    const ctx = setup();
    ctx.player.cue(track("a"), 9999);
    expect(ctx.player.getState().positionSec).toBe(200);
  });

  it("loading another song replaces a cued one", async () => {
    const ctx = setup();
    ctx.player.cue(track("a"), 42);
    void ctx.player.load(track("b"));
    await flush();
    expect(ctx.calls.map((c) => c.id)).toEqual(["b"]);
    ctx.calls[0].resolve("http://127.0.0.1:1/s/b");
    await flush();
    ctx.media.becomePlayable(200);
    await flush();
    expect(ctx.media.currentTime).toBe(0);
  });

  it("every load gets a new playId, even for the same track", async () => {
    const ctx = setup();
    void ctx.player.load(track("a"));
    const first = ctx.player.getState().playId;
    void ctx.player.load(track("a"));
    expect(ctx.player.getState().playId).not.toBe(first);
  });

  it("starts idle", () => {
    expect(setup().player.getState()).toMatchObject({ status: "idle", track: null });
  });

  it("load: loading -> resolve -> attach file -> playable -> playing", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    expect(ctx.player.getState()).toMatchObject({ status: "loading", durationSec: 200 });
    await flush();
    ctx.calls[0].resolve("asset://a");
    await flush();
    expect(ctx.media.src).toBe("asset://a");
    expect(ctx.player.getState().status).toBe("loading");
    ctx.media.becomePlayable(201.5);
    await done;
    expect(ctx.player.getState()).toMatchObject({ status: "playing", durationSec: 201.5, error: null });
  });

  it("pause and play toggle between ready and playing", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    await ctx.player.pause();
    expect(ctx.player.getState().status).toBe("ready");
    await ctx.player.togglePlay();
    expect(ctx.player.getState().status).toBe("playing");
  });

  it("seek sets the position immediately and clamps to the track", async () => {
    const ctx = setup();
    await playTrack(ctx, "a", 200);
    await ctx.player.seek(150);
    expect([ctx.media.currentTime, ctx.player.getState().positionSec]).toEqual([150, 150]);
    await ctx.player.seek(999);
    expect(ctx.media.currentTime).toBe(200);
    await ctx.player.seek(-5);
    expect(ctx.media.currentTime).toBe(0);
  });

  it("follows the media element's progress", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    ctx.media.currentTime = 42.5;
    ctx.media.emit("timeupdate");
    expect(ctx.player.getState().positionSec).toBe(42.5);
  });

  it("volume clamps; mute toggles without losing the level", async () => {
    const ctx = setup();
    await ctx.player.setVolume(1.7);
    expect([ctx.media.volume, ctx.player.getState().volume]).toEqual([1, 1]);
    await ctx.player.setVolume(0.3);
    await ctx.player.toggleMute();
    expect([ctx.media.muted, ctx.player.getState().volume]).toEqual([true, 0.3]);
    await ctx.player.setVolume(0.5); // changing volume unmutes
    expect(ctx.player.getState().muted).toBe(false);
  });

  it("a newer load wins even if the older one resolves later", async () => {
    const ctx = setup();
    void ctx.player.load(track("a"));
    const second = ctx.player.load(track("b"));
    await flush();
    ctx.calls[1].resolve("asset://b");
    await flush();
    ctx.calls[0].resolve("asset://a"); // late
    await flush();
    ctx.media.becomePlayable(100);
    await second;
    expect(ctx.media.src).toBe("asset://b");
    expect(ctx.player.getState()).toMatchObject({ status: "playing" });
    expect(ctx.player.getState().track?.sourceId).toBe("b");
  });

  it("events from the previous track are ignored while the next one loads", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    void ctx.player.load(track("b"));
    ctx.media.currentTime = 99;
    ctx.media.emit("timeupdate");
    ctx.media.emit("ended");
    ctx.media.fail(3);
    expect(ctx.player.getState()).toMatchObject({ status: "loading", positionSec: 0, error: null });
    expect(ctx.media.src).toBe(""); // the old file is detached
  });

  it("resolve failures become errors with the source's code", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].reject(new SourceError("blocked", "Sign in to confirm you're not a bot"));
    await done;
    expect(ctx.player.getState()).toMatchObject({ status: "error", error: { code: "blocked" } });
  });

  it("a superseded resolve is silent", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].reject(new SourceError("superseded", "newer"));
    await done;
    expect(ctx.player.getState()).toMatchObject({ status: "loading", error: null });
  });

  it("an undecodable file becomes a media error", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("asset://a");
    await flush();
    ctx.media.fail(3);
    await done;
    expect(ctx.player.getState()).toMatchObject({
      status: "error",
      error: { code: "media", message: "The audio file couldn't be decoded." },
    });
  });

  it("a slow load that keeps receiving data is not timed out", async () => {
    const ctx = setup(); // stall timeout: 1000 ms
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("http://127.0.0.1:1/s/a");
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(800);
      ctx.media.emit("progress"); // data still arriving after 4 s total
    }
    expect(ctx.player.getState().status).toBe("loading");
    ctx.media.becomePlayable(30);
    await done;
    expect(ctx.player.getState().status).toBe("playing");
  });

  it("never stays loading: a file that never becomes playable times out", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].resolve("asset://a");
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(ctx.player.getState()).toMatchObject({ status: "error", error: { code: "timeout" } });
  });

  it("retry loads the same track again after an error", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].reject(new SourceError("network", "offline"));
    await done;
    void ctx.player.retry();
    await flush();
    expect(ctx.calls.map((c) => c.id)).toEqual(["a", "a"]);
    expect(ctx.player.getState().status).toBe("loading");
  });

  it("play/seek do nothing while loading or after an error", async () => {
    const ctx = setup();
    void ctx.player.load(track("a"));
    await ctx.player.play();
    await ctx.player.seek(10);
    expect(ctx.media.paused).toBe(true);
    expect(ctx.media.currentTime).toBe(0);
  });

  it("a rejected play() (e.g. not allowed) is an error; an aborted one is not", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    await ctx.player.pause();
    ctx.media.playResult = Promise.reject(Object.assign(new Error("interrupted"), { name: "AbortError" }));
    await ctx.player.play();
    expect(ctx.player.getState().status).toBe("ready");
    ctx.media.playResult = Promise.reject(Object.assign(new Error("not allowed"), { name: "NotAllowedError" }));
    await ctx.player.play();
    expect(ctx.player.getState()).toMatchObject({ status: "error", error: { code: "media" } });
  });

  it("ended leaves the track ready at its end", async () => {
    const ctx = setup();
    await playTrack(ctx, "a", 200);
    ctx.media.paused = true;
    ctx.media.emit("ended");
    expect(ctx.player.getState()).toMatchObject({ status: "ready", positionSec: 200 });
  });

  it("buffering: waiting while playing shows it, playing clears it", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    ctx.media.emit("waiting");
    expect(ctx.player.getState().buffering).toBe(true);
    ctx.media.emit("playing");
    expect(ctx.player.getState().buffering).toBe(false);
  });

  it("waiting while paused is not buffering", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    await ctx.player.pause();
    ctx.media.emit("waiting");
    expect(ctx.player.getState().buffering).toBe(false);
  });

  it("reports how far audio is available from the current position", async () => {
    const ctx = setup();
    await playTrack(ctx, "a", 200);
    ctx.media.ranges = [[0, 40]];
    ctx.media.emit("progress");
    expect(ctx.player.getState().bufferedSec).toBe(40);

    // Seeked ahead into a separate range: report that range, not the first one.
    ctx.media.ranges = [[0, 40], [120, 130]];
    ctx.media.currentTime = 125;
    ctx.media.emit("timeupdate");
    expect(ctx.player.getState().bufferedSec).toBe(130);

    // Position in a gap: nothing playable yet from here.
    ctx.media.currentTime = 80;
    ctx.media.emit("timeupdate");
    expect(ctx.player.getState().bufferedSec).toBe(0);
  });

  it("a new load resets buffering state", async () => {
    const ctx = setup();
    await playTrack(ctx, "a");
    ctx.media.ranges = [[0, 50]];
    ctx.media.emit("progress");
    ctx.media.emit("waiting");
    void ctx.player.load(track("b"));
    expect(ctx.player.getState()).toMatchObject({ buffering: false, bufferedSec: 0, status: "loading" });
  });

  it("play after an error retries the track", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a"));
    await flush();
    ctx.calls[0].reject(new SourceError("network", "offline"));
    await done;
    void ctx.player.togglePlay();
    await flush();
    expect(ctx.calls.map((c) => c.id)).toEqual(["a", "a"]);
  });

  it("notifies ended listeners only for the current track's real end", async () => {
    const ctx = setup();
    let ended = 0;
    const off = ctx.player.onEnded(() => ended++);
    await playTrack(ctx, "a");
    ctx.media.emit("ended");
    expect(ended).toBe(1);
    void ctx.player.load(track("b"));
    ctx.media.emit("ended"); // stale event while the next track loads
    expect(ended).toBe(1);
    off();
  });

  it("unknown duration falls back to the media element's", async () => {
    const ctx = setup();
    const done = ctx.player.load(track("a", null));
    expect(ctx.player.getState().durationSec).toBe(0);
    await flush();
    ctx.calls[0].resolve("asset://a");
    await flush();
    ctx.media.becomePlayable(123);
    await done;
    expect(ctx.player.getState().durationSec).toBe(123);
  });
});
