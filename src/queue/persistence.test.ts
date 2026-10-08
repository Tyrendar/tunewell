import { describe, expect, it } from "vitest";
import type { PlayerState } from "../player/types";
import type { SourceTrack } from "../sources";
import { connectPersistence, parseSaved, restorePlayback, type SavedPlayback } from "./persistence";
import { QueueController } from "./QueueController";

const song = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: `Song ${id}`, artist: null, album: null, durationMs: 200_000,
  artworkUrl: null, sourceUrl: null,
});

function fakePlayer() {
  let state: PlayerState = {
    track: null, status: "idle", positionSec: 0, durationSec: 0, volume: 1, muted: false, error: null,
    buffering: false, bufferedSec: 0, playId: 0,
  };
  const listeners: (() => void)[] = [];
  const calls: string[] = [];
  const set = (patch: Partial<PlayerState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  return {
    calls,
    set,
    getState: () => state,
    subscribe: (l: () => void) => (listeners.push(l), () => {}),
    load: async (t: SourceTrack) => {
      calls.push(`load ${t.sourceId}`);
      set({ track: t, status: "playing", playId: state.playId + 1 });
    },
    play: async () => {},
    seek: async () => {},
    onEnded: () => () => {},
    cue: (t: SourceTrack, pos: number) => {
      calls.push(`cue ${t.sourceId} @${pos}`);
      set({ track: t, status: "ready", positionSec: pos });
    },
  };
}

function setup() {
  const player = fakePlayer();
  const queue = new QueueController(player, () => 0.5);
  const saved: SavedPlayback[] = [];
  const timers: (() => void)[] = [];
  const persistence = connectPersistence(queue, player, (v) => saved.push(v), (fn) => (timers.push(fn), timers.length), () => {});
  const runTimers = () => timers.splice(0).forEach((fn) => fn());
  return { player, queue, saved, runTimers, persistence };
}

describe("saving playback", () => {
  it("saves the queue and position after changes, batched", () => {
    const { player, queue, saved, runTimers } = setup();
    queue.playAll([song("a"), song("b"), song("c")]);
    queue.next();
    player.set({ positionSec: 42 });
    expect(saved).toEqual([]); // waits a moment, so a burst of changes is one save
    runTimers();
    expect(saved).toHaveLength(1);
    expect(saved[0].queue.tracks.map((t) => t.sourceId)).toEqual(["a", "b", "c"]);
    expect([saved[0].queue.index, saved[0].positionSec]).toEqual([1, 42]);
  });

  it("small position changes don't save; 5 s of progress does", () => {
    const { player, queue, saved, runTimers } = setup();
    queue.playNow(song("a"));
    runTimers();
    const before = saved.length;
    player.set({ positionSec: 2 });
    runTimers();
    expect(saved.length).toBe(before);
    player.set({ positionSec: 6 });
    runTimers();
    expect(saved.length).toBe(before + 1);
  });

  it("pausing saves", () => {
    const { player, queue, saved, runTimers } = setup();
    queue.playNow(song("a"));
    runTimers();
    const before = saved.length;
    player.set({ status: "ready", positionSec: 1 });
    runTimers();
    expect(saved.length).toBe(before + 1);
  });

  it("flush saves immediately", () => {
    const { queue, saved, persistence } = setup();
    queue.playNow(song("a"));
    persistence.flush();
    expect(saved).toHaveLength(1);
  });
});

describe("restoring playback", () => {
  it("round trip: same queue, shuffle, repeat; the song is cued at its position, not loaded", () => {
    const first = setup();
    first.queue.playAll([song("a"), song("b"), song("c"), song("d")]);
    first.queue.setShuffle(true);
    first.queue.cycleRepeat();
    first.player.set({ positionSec: 77 });
    first.persistence.flush();
    const saved = parseSaved(JSON.parse(JSON.stringify(first.saved.at(-1))))!;

    const second = setup();
    restorePlayback(saved, second.queue, second.player);
    expect(second.player.calls).toEqual(["cue a @77"]);
    const q = second.queue.getState();
    expect([q.shuffle, q.repeat, q.index]).toEqual([true, "queue", 0]);
    expect(q.items.map((i) => i.track.sourceId)).toEqual(first.queue.getState().items.map((i) => i.track.sourceId));
    // Turning shuffle off restores the original order, as before the restart.
    second.queue.setShuffle(false);
    expect(second.queue.getState().items.map((i) => i.track.sourceId)).toEqual(["a", "b", "c", "d"]);
  });

  it("restored songs can be auto-skipped (they weren't picked one by one)", () => {
    const { queue, player } = setup();
    restorePlayback(
      { version: 1, queue: { tracks: [song("a")], index: 0, shuffle: false, repeat: "off", unshuffledOrder: [] }, positionSec: 0 },
      queue,
      player,
    );
    expect(queue.canAutoSkip()).toBe(true);
  });

  it("damaged or unexpected saved data is ignored", () => {
    for (const bad of [null, 42, {}, { version: 2 }, { version: 1, queue: { tracks: [{ title: 1 }], index: 0, shuffle: false, repeat: "off" } },
      { version: 1, queue: { tracks: [], index: "0", shuffle: false, repeat: "off" } },
      { version: 1, queue: { tracks: [], index: 0, shuffle: false, repeat: "sometimes" } }]) {
      expect(parseSaved(bad)).toBeNull();
    }
  });

  it("an out-of-range index falls back to the first song; an empty queue restores nothing", () => {
    const { queue, player } = setup();
    restorePlayback({ version: 1, queue: { tracks: [song("a")], index: 9, shuffle: false, repeat: "off", unshuffledOrder: [] }, positionSec: 5 }, queue, player);
    expect(player.calls).toEqual(["cue a @5"]);
    const empty = setup();
    restorePlayback({ version: 1, queue: { tracks: [], index: -1, shuffle: false, repeat: "off", unshuffledOrder: [] }, positionSec: 0 }, empty.queue, empty.player);
    expect(empty.player.calls).toEqual([]);
  });

  it("canAutoSkip: not for 'play now' or a song picked in the queue; yes after advancing", () => {
    const { queue } = setup();
    queue.playNow(song("a"));
    expect(queue.canAutoSkip()).toBe(false);
    queue.addToQueue(song("b"));
    queue.next();
    expect(queue.canAutoSkip()).toBe(true);
    queue.jumpTo(queue.getState().items[0].uid);
    expect(queue.canAutoSkip()).toBe(false);
  });
});
