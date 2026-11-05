import { describe, expect, it, vi } from "vitest";
import { AudioPlayer } from "../player/AudioPlayer";
import { NativeMediaElement, type NativeBridge, type NativeEvent } from "../player/nativeMedia";
import type { PlayerState } from "../player/types";
import type { QueueState } from "../queue/queue";
import type { SourceTrack } from "../sources/types";
import { AUDIO_OPTIONS_DEFAULTS, type AudioOptions } from "./audioOptions";
import { connectTransitions, sameAlbum, transitionFor } from "./transitions";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const song = (id: string, album: string | null = null, artist = "A", minutes = 4): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist, album, durationMs: minutes * 60_000, artworkUrl: null, sourceUrl: null,
});
const opts = (o: Partial<AudioOptions>): AudioOptions => ({ ...AUDIO_OPTIONS_DEFAULTS, ...o });

describe("how one song moves to the next", () => {
  it("gapless by default; a crossfade when set, but never inside an album; podcasts one at a time", () => {
    expect(transitionFor(song("a"), song("b"), 240, opts({}))).toEqual({ fadeMs: 0 });
    expect(transitionFor(song("a"), song("b"), 240, opts({ gapless: false }))).toBeNull();
    expect(transitionFor(song("a"), song("b"), 240, opts({ crossfadeSec: 6 }))).toEqual({ fadeMs: 6000 });
    expect(transitionFor(song("a", "Live"), song("b", "Live"), 240, opts({ crossfadeSec: 6 }))).toEqual({ fadeMs: 0 });
    expect(transitionFor(song("a", "Live", "A"), song("b", "Live", "B"), 240, opts({ crossfadeSec: 6 }))).toEqual({ fadeMs: 6000 });
    expect(transitionFor(song("ep", null, "A", 60), song("b"), 3600, opts({ crossfadeSec: 6 }))).toBeNull();
    expect(transitionFor(song("a"), song("a"), 240, opts({}))).toBeNull();
    expect(sameAlbum(song("a", " live "), song("b", "Live"))).toBe(true);
  });
});

describe("telling the player the next song", () => {
  function setup(options: Partial<AudioOptions> = {}) {
    const a = song("a"), b = song("b"), c = song("c");
    let p: PlayerState = { track: a, status: "playing", positionSec: 10, durationSec: 240, volume: 1, muted: false, error: null, buffering: false, bufferedSec: 0, playId: 1 };
    let q: QueueState = { items: [{ uid: "1", track: a }, { uid: "2", track: b }, { uid: "3", track: c }], index: 0, shuffle: false, repeat: "off", unshuffledOrder: [] };
    const pl = new Set<() => void>(), ql = new Set<() => void>();
    const prepared: { key: string; fadeMs: number }[] = [];
    let cancelled = 0;
    let preparedNext: string | null = null;
    const element = {
      prepareNext: (n: { key: string; fadeMs: number }) => (prepared.push(n), (preparedNext = n.key)),
      cancelNext: () => (cancelled++, (preparedNext = null)),
      get preparedNext() { return preparedNext; },
    };
    connectTransitions({
      player: { getState: () => p, subscribe: (l) => (pl.add(l), () => void pl.delete(l)) },
      queue: { getState: () => q, subscribe: (l) => (ql.add(l), () => void ql.delete(l)) },
      element, resolve: async (t) => ({ url: `http://x/${t.sourceId}` }), options: () => opts(options),
    });
    const at = (sec: number) => ((p = { ...p, positionSec: sec }), pl.forEach((l) => l()));
    const reorder = () => ((q = { ...q, items: [q.items[0], q.items[2], q.items[1]] }), ql.forEach((l) => l()));
    return { at, reorder, prepared, cancelled: () => cancelled };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("near the end, once; called off when the next song changes, and the new one told", async () => {
    const t = setup({ crossfadeSec: 6 });
    t.at(100);
    await flush();
    expect(t.prepared).toEqual([]); // not near the end yet
    t.at(215);
    await flush();
    t.at(216);
    await flush();
    expect(t.prepared.map((n) => [n.key, n.fadeMs])).toEqual([["youtube:b", 6000]]);
    t.reorder();
    await flush();
    expect(t.cancelled()).toBe(1);
    expect(t.prepared.map((n) => n.key)).toEqual(["youtube:b", "youtube:c"]);
  });

  it("nothing when gapless is off and there's no crossfade", async () => {
    const t = setup({ gapless: false });
    t.at(235);
    await flush();
    expect(t.prepared).toEqual([]);
  });
});

describe("handing over to the song the player moved on to", () => {
  function bridge() {
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const listeners: ((e: NativeEvent) => void)[] = [];
    const b: NativeBridge = { call: async (c, a) => void calls.push([c, a]), onEvent: (l) => void listeners.push(l) };
    return { b, calls, emit: (e: NativeEvent) => listeners.forEach((l) => l(e)) };
  }

  it("the next song isn't loaded again: it's taken over, and the queue's song ends as it moves on", async () => {
    const { b, calls, emit } = bridge();
    const media = new NativeMediaElement(b);
    const resolve = vi.fn(async (t: SourceTrack) => ({ url: `http://x/${t.sourceId}`, cached: false }));
    const player = new AudioPlayer(media, { resolve }, 5000);
    const ended = vi.fn(() => void player.load(song("b")));
    player.onEnded(ended);

    void player.load(song("a"));
    await new Promise((r) => setTimeout(r, 0));
    const seqA = (calls.find((c) => c[0] === "load")![1] as { seq: number }).seq;
    emit({ type: "state", seq: seqA, state: 3, playWhenReady: false, playing: false, position: 230_000, duration: 240_000 });
    await new Promise((r) => setTimeout(r, 0));
    emit({ type: "state", seq: seqA, state: 3, playWhenReady: true, playing: true, position: 230_000, duration: 240_000 });
    expect(player.getState().status).toBe("playing");

    media.prepareNext({ key: "youtube:b", url: "http://x/b", fadeMs: 0, title: "b", artist: "A", album: null, artworkUrl: null });
    expect(calls.at(-1)![0]).toBe("next");
    const token = (calls.at(-1)![1] as { token: string }).token;
    emit({ type: "advanced", token });
    expect(ended).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 0));
    const adopt = calls.find((c) => c[0] === "adopt");
    expect(adopt).toBeTruthy();
    expect(calls.filter((c) => c[0] === "load")).toHaveLength(1); // b wasn't loaded again
    const fromNext = calls.slice(calls.findIndex((c) => c[0] === "next"));
    expect(fromNext.some((c) => c[0] === "pause" || c[0] === "stop")).toBe(false); // nor paused while handing over
    expect(resolve).toHaveBeenCalledTimes(1);
    const seqB = (adopt![1] as { seq: number }).seq;
    emit({ type: "state", seq: seqB, state: 3, playWhenReady: true, playing: true, position: 1000, duration: 200_000 });
    await new Promise((r) => setTimeout(r, 0));
    emit({ type: "state", seq: seqB, state: 3, playWhenReady: true, playing: true, position: 1500, duration: 200_000 });
    expect(player.getState()).toMatchObject({ status: "playing", durationSec: 200 });
    expect(player.getState().track?.sourceId).toBe("b");
  });

  it("if the queue wants another song, the told one is called off and that one loads", async () => {
    const { b, calls } = bridge();
    const media = new NativeMediaElement(b);
    media.prepareNext({ key: "youtube:b", url: "http://x/b", fadeMs: 4000, title: "b", artist: null, album: null, artworkUrl: null });
    expect(media.takeOver("youtube:c")).toBe(false);
    expect(calls.at(-1)![0]).toBe("cancelNext");
    expect(media.preparedNext).toBeNull();
  });
});
