import { describe, expect, it, vi } from "vitest";
import { NativeMediaElement, nativeMediaSession, type NativeBridge, type NativeEvent } from "./nativeMedia";

/** A bridge that records commands and lets the test play the native side. */
function fakeBridge() {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const listeners: ((e: NativeEvent) => void)[] = [];
  const bridge: NativeBridge = {
    call: async (command, args) => void calls.push([command, args]),
    onEvent: (l) => void listeners.push(l),
  };
  const emit = (e: NativeEvent) => listeners.forEach((l) => l(e));
  return { bridge, calls, emit };
}

function recorder(media: EventTarget) {
  const fired: string[] = [];
  for (const type of ["canplay", "play", "playing", "pause", "waiting", "ended", "error", "durationchange"]) {
    media.addEventListener(type, () => fired.push(type));
  }
  return fired;
}

describe("NativeMediaElement", () => {
  it("loads with a sequence number and replays native state as media events", () => {
    const { bridge, calls, emit } = fakeBridge();
    const media = new NativeMediaElement(bridge);
    const fired = recorder(media);
    media.src = "http://127.0.0.1:5000/s/token";
    const seq = (calls[calls.length - 1]![1] as { seq: number }).seq;
    expect(calls[calls.length - 1]).toEqual(["load", { url: "http://127.0.0.1:5000/s/token", seq, startMs: 0 }]);

    emit({ type: "state", seq, state: 3, playWhenReady: false, playing: false, position: 0, duration: 262_000, buffered: 30_000 });
    expect(media.duration).toBe(262);
    expect(media.buffered.end(0)).toBe(30);
    emit({ type: "state", seq, state: 3, playWhenReady: true, playing: true, position: 1000, duration: 262_000 });
    emit({ type: "state", seq, state: 2, playWhenReady: true, playing: false, position: 5000 });
    emit({ type: "state", seq, state: 3, playWhenReady: false, playing: false, position: 6000 });
    emit({ type: "state", seq, state: 4, playWhenReady: false, playing: false, position: 262_000 });
    expect(fired).toEqual(["durationchange", "canplay", "play", "playing", "waiting", "pause", "ended"]);
    expect(media.currentTime).toBe(262);
  });

  it("ignores a previous song's late events", () => {
    const { bridge, calls, emit } = fakeBridge();
    const media = new NativeMediaElement(bridge);
    media.src = "http://127.0.0.1:5000/s/first";
    const first = (calls[calls.length - 1]![1] as { seq: number }).seq;
    media.src = "http://127.0.0.1:5000/s/second";
    const fired = recorder(media);
    emit({ type: "state", seq: first, state: 4, playing: false });
    emit({ type: "error", seq: first, message: "old" });
    expect(fired).toEqual([]);
    expect(media.error).toBeNull();
  });

  it("unloading stops the native player only if no song follows; errors surface as a media error", () => {
    vi.useFakeTimers();
    const { bridge, calls, emit } = fakeBridge();
    const media = new NativeMediaElement(bridge);
    media.src = "http://127.0.0.1:5000/s/song";
    const seq = (calls[calls.length - 1]![1] as { seq: number }).seq;
    const fired = recorder(media);
    emit({ type: "error", seq, message: "Source error" });
    expect(fired).toEqual(["error"]);
    expect(media.error).toEqual({ code: 2 });

    // Between songs: the next one arrives, so the session (and background playback) survives.
    media.removeAttribute("src");
    media.load();
    media.src = "http://127.0.0.1:5000/s/next";
    vi.advanceTimersByTime(60_000);
    expect(calls.map(([command]) => command)).not.toContain("stop");

    // Nothing follows: stop after a while.
    media.removeAttribute("src");
    media.load();
    vi.advanceTimersByTime(60_000);
    expect(calls[calls.length - 1]).toEqual(["stop", undefined]);
    vi.useRealTimers();
  });

  it("a seek isn't undone by a position report from before it landed", () => {
    const { bridge, calls, emit } = fakeBridge();
    const media = new NativeMediaElement(bridge);
    media.src = "http://127.0.0.1:5000/s/song";
    const seq = (calls[calls.length - 1]![1] as { seq: number }).seq;
    media.currentTime = 120;
    expect(calls[calls.length - 1]).toEqual(["seek", { ms: 120_000 }]);
    emit({ type: "time", seq, position: 10_000 });
    expect(media.currentTime).toBe(120);
    emit({ type: "time", seq, position: 120_400 });
    expect(media.currentTime).toBeCloseTo(120.4);
  });

  it("mute and volume go to the native player", () => {
    const { bridge, calls } = fakeBridge();
    const media = new NativeMediaElement(bridge);
    media.volume = 0.5;
    media.muted = true;
    media.muted = false;
    expect(calls.map(([, args]) => args)).toEqual([{ volume: 0.5 }, { volume: 0 }, { volume: 0.5 }]);
  });
});

describe("nativeMediaSession", () => {
  it("sends metadata and runs next/previous pressed outside the app", () => {
    const { bridge, calls, emit } = fakeBridge();
    const session = nativeMediaSession(bridge);
    const pressed: string[] = [];
    session.setActionHandler("nexttrack", () => pressed.push("next"));
    session.setActionHandler("previoustrack", () => pressed.push("previous"));
    session.metadata = { title: "Karma Police", artist: "Radiohead", album: "", artwork: [{ src: "https://img/large", sizes: "544x544" }] };
    expect(calls[calls.length - 1]).toEqual(["metadata", { title: "Karma Police", artist: "Radiohead", album: null, artworkUrl: "https://img/large" }]);
    emit({ type: "action", action: "nexttrack" });
    emit({ type: "action", action: "previoustrack" });
    expect(pressed).toEqual(["next", "previous"]);
  });
});
