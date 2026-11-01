import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../../sources";
import { current, history, upcoming } from "../queue";
import { QueueController, type QueuePlayer, type ShuffleEngine } from "../QueueController";
import { DEFAULT_WEIGHTS } from "./settings";
import type { SmartContext } from "./smart";
import { parseSaved } from "../persistence";
import type { ShuffleMode } from "./engine";

const track = (id: string): SourceTrack => ({
  source: "t", sourceId: id, title: id, artist: null, album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null,
});
const tracks = (n: number) => Array.from({ length: n }, (_, i) => track(`s${i}`));

class FakePlayer implements QueuePlayer {
  positionSec = 0;
  private ended: (() => void)[] = [];
  async load() {}
  async play() {}
  async seek(p: number) {
    this.positionSec = p;
  }
  getState() {
    return { positionSec: this.positionSec, status: "playing" as const };
  }
  onEnded(l: () => void) {
    this.ended.push(l);
    return () => {};
  }
  finish() {
    this.ended.forEach((l) => l());
  }
}

/** A queue with the Android shuffle engine (a repeatable random source). */
function setup(mode: ShuffleMode = "classic", engine: Partial<ShuffleEngine> = {}) {
  const player = new FakePlayer();
  let r = 0.123;
  const random = () => (r = (r * 9301 + 0.49297) % 1);
  return { player, q: new QueueController(player, random, undefined, { mode: () => mode, ...engine }) };
}
const now = (q: QueueController) => current(q.getState())?.track.sourceId;
const next = (q: QueueController) => upcoming(q.getState()).map((i) => i.track.sourceId);
const past = (q: QueueController) => history(q.getState()).map((i) => i.track.sourceId);

describe("shuffle with the engine (Android)", () => {
  it("shuffling a list starts a round in the chosen mode, with every song once", () => {
    const { q } = setup();
    q.playAll(tracks(12), { shuffle: true });
    expect(q.getState().shuffleState).toMatchObject({ mode: "classic", cycle: 0 });
    expect(new Set([now(q), ...next(q)]).size).toBe(12);
  });

  it("Next and Previous walk the shuffled order; nothing reshuffles while playing", () => {
    const { player, q } = setup();
    q.playAll(tracks(6), { shuffle: true });
    const order = [now(q), ...next(q)];
    q.next();
    q.next();
    expect(now(q)).toBe(order[2]);
    expect(past(q)).toEqual(order.slice(0, 2));
    q.previous();
    expect(now(q)).toBe(order[1]);
    player.finish();
    expect(now(q)).toBe(order[2]);
    expect([...past(q), now(q), ...next(q)]).toEqual(order);
  });

  it("songs you added stay first, in your order, when shuffling and changing mode", () => {
    const { q } = setup();
    q.playAll(tracks(8));
    q.addToQueue(track("mine1"));
    q.addToQueue(track("mine2"));
    q.setShuffle(true);
    expect(next(q).slice(0, 2)).toEqual(["mine1", "mine2"]);
    q.reshuffle();
    expect(next(q).slice(0, 2)).toEqual(["mine1", "mine2"]);
    expect(now(q)).toBe("s0");
  });

  it("turning shuffle off restores the list's order and drops the shuffle state", () => {
    const { q } = setup();
    q.playAll(tracks(5));
    q.setShuffle(true);
    q.setShuffle(false);
    expect(next(q)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(q.getState().shuffleState).toBeUndefined();
  });

  it("repeat-queue starts the next round in a new order, with the song just heard last", () => {
    const { player, q } = setup();
    q.playAll(tracks(6), { shuffle: true });
    q.setRepeat("queue");
    const first = [now(q), ...next(q)];
    for (let i = 0; i < 6; i++) player.finish();
    const s = q.getState();
    expect(s.shuffleState?.cycle).toBe(1);
    expect(s.index).toBe(0);
    const second = s.items.map((i) => i.track.sourceId);
    expect(new Set(second).size).toBe(6);
    expect(second.at(-1)).toBe(first.at(-1));
  });

  it("repeat-track replays; a single-song list repeats without trouble", () => {
    const { player, q } = setup();
    q.playAll([track("only")], { shuffle: true });
    q.setRepeat("queue");
    player.finish();
    expect(now(q)).toBe("only");
    q.setRepeat("track");
    player.finish();
    expect(now(q)).toBe("only");
  });

  it("survives a restart: order, position and shuffle state come back as they were", () => {
    const { q } = setup();
    q.playAll(tracks(7), { shuffle: true });
    q.next();
    const before = { now: now(q), next: next(q), past: past(q), state: q.getState().shuffleState };
    const saved = parseSaved(JSON.parse(JSON.stringify({ version: 1, queue: q.snapshot(), positionSec: 12 })));
    const { q: again } = setup();
    again.restore(saved!.queue);
    expect({ now: now(again), next: next(again), past: past(again), state: again.getState().shuffleState }).toEqual(before);
  });

  it("a queue saved before the engine existed carries on as Classic; desktop keeps no engine state", () => {
    const { q } = setup();
    q.restore({ tracks: tracks(3), index: 0, shuffle: true, repeat: "off", unshuffledOrder: [0, 1, 2] });
    expect(q.getState().shuffleState?.mode).toBe("classic");
    const desktop = new QueueController(new FakePlayer(), () => 0.5);
    desktop.playAll(tracks(3), { shuffle: true });
    expect(desktop.getState().shuffleState).toBeUndefined();
  });

  it("damaged shuffle state in a save is ignored, not trusted", () => {
    const saved = parseSaved({
      version: 1,
      positionSec: 0,
      queue: { tracks: tracks(2), index: 0, shuffle: true, repeat: "off", unshuffledOrder: [], shuffleState: { mode: "chaos", seed: -1, cycle: 0.5 } },
    });
    expect(saved?.queue.shuffleState).toBeUndefined();
  });

  it("Smart orders with your taste and history, seeing what played before in the queue", () => {
    const seen: string[][] = [];
    const context = (recent: { track: SourceTrack }[]): SmartContext => {
      seen.push(recent.map((i) => i.track.sourceId));
      return { now: 0, profile: null, lastHeard: () => undefined, recent: recent as never, artistSeparation: 2, avoidRepeatsDays: 7, weights: DEFAULT_WEIGHTS };
    };
    const { q } = setup("smart", { context });
    q.playAll(tracks(3));
    q.next();
    q.setShuffle(true);
    expect(q.getState().shuffleState?.mode).toBe("smart");
    expect(seen.at(-1)).toEqual(["s0"]);
  });

  it("Shuffle library: shuffles in the mode asked for, whatever mode is chosen", () => {
    const { q } = setup("classic");
    q.playAll(tracks(10), { shuffle: true, mode: "smart" });
    expect(q.getState().shuffleState?.mode).toBe("smart");
    expect(new Set([now(q), ...next(q)]).size).toBe(10);
    q.playAll(tracks(4), { shuffle: true });
    expect(q.getState().shuffleState?.mode).toBe("classic");
  });

  it("repeat with Smart: the next round is Smart too, every song once", () => {
    const { player, q } = setup("smart", {
      context: (recent) => ({ now: 0, profile: null, lastHeard: () => undefined, recent, artistSeparation: 2, avoidRepeatsDays: 7, weights: DEFAULT_WEIGHTS }),
    });
    q.playAll(tracks(6), { shuffle: true });
    q.setRepeat("queue");
    for (let i = 0; i < 6; i++) player.finish();
    const s = q.getState();
    expect(s.shuffleState).toMatchObject({ mode: "smart", cycle: 1 });
    expect(new Set(s.items.map((i) => i.track.sourceId)).size).toBe(6);
  });
});
