import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources";
import type { PlayerStatus } from "../player/types";
import { current, upcoming } from "./queue";
import { QueueController, type QueuePlayer } from "./QueueController";

const track = (id: string): SourceTrack => ({
  source: "t", sourceId: id, title: id, artist: null, album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null,
});

/** Records what the controller asks the player to do. */
class FakePlayer implements QueuePlayer {
  calls: string[] = [];
  positionSec = 0;
  status: PlayerStatus = "idle";
  private ended: (() => void)[] = [];
  async load(t: SourceTrack) {
    this.calls.push(`load ${t.sourceId}`);
    this.positionSec = 0;
  }
  async play() {
    this.calls.push("play");
  }
  async seek(p: number) {
    this.calls.push(`seek ${p}`);
    this.positionSec = p;
  }
  getState() {
    return { positionSec: this.positionSec, status: this.status };
  }
  onEnded(l: () => void) {
    this.ended.push(l);
    return () => {};
  }
  finish() {
    this.ended.forEach((l) => l());
  }
}

function setup() {
  const player = new FakePlayer();
  return { player, q: new QueueController(player, () => 0.5) };
}
const now = (q: QueueController) => current(q.getState())?.track.sourceId;
const next = (q: QueueController) => upcoming(q.getState()).map((i) => i.track.sourceId);

describe("QueueController", () => {
  it("play now loads the song", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    expect(player.calls).toEqual(["load a"]);
  });

  it("adding to an idle queue starts playing; adding to a busy one doesn't interrupt", () => {
    const { player, q } = setup();
    q.addToQueue(track("a"));
    q.addToQueue(track("b"));
    q.playNext(track("c"));
    expect(player.calls).toEqual(["load a"]);
    expect(next(q)).toEqual(["c", "b"]);
  });

  it("a finished song plays the next one, and the end of the queue stops", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.addToQueue(track("b"));
    player.finish();
    expect(now(q)).toBe("b");
    player.finish();
    expect(player.calls).toEqual(["load a", "load b"]);
  });

  it("repeat track replays the song from the start", async () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.addToQueue(track("b"));
    q.cycleRepeat(); // queue
    q.cycleRepeat(); // track
    player.finish();
    await Promise.resolve();
    expect(player.calls).toEqual(["load a", "seek 0", "play"]);
    expect(now(q)).toBe("a");
  });

  it("repeat queue wraps around after the last song", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.addToQueue(track("b"));
    q.cycleRepeat(); // queue
    player.finish();
    player.finish();
    expect(now(q)).toBe("a");
    expect(player.calls).toEqual(["load a", "load b", "load a"]);
  });

  it("previous restarts the song when past 3 s, otherwise goes back", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.playNow(track("b"));
    player.positionSec = 42;
    q.previous();
    expect(player.calls.at(-1)).toBe("seek 0");
    expect(now(q)).toBe("b");
    player.positionSec = 1;
    q.previous();
    expect(now(q)).toBe("a");
    expect(player.calls.at(-1)).toBe("load a");
  });

  it("previous on the first song restarts it", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.previous();
    expect(player.calls).toEqual(["load a", "seek 0"]);
  });

  it("jumping to an upcoming song loads it; jumping to the current one does nothing", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.addToQueue(track("b"));
    q.addToQueue(track("c"));
    const c = upcoming(q.getState())[1];
    q.jumpTo(c.uid);
    q.jumpTo(c.uid);
    expect(player.calls).toEqual(["load a", "load c"]);
  });

  it("editing the queue never interrupts what's playing", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    ["b", "c", "d"].forEach((id) => q.addToQueue(track(id)));
    const [b, , d] = upcoming(q.getState());
    q.moveUpcoming(d.uid, 0);
    q.remove(b.uid);
    q.toggleShuffle();
    q.toggleShuffle();
    q.clearUpcoming();
    expect(player.calls).toEqual(["load a"]);
    expect(next(q)).toEqual([]);
  });

  it("play all replaces up next and starts the first song; songs you added play right after it", () => {
    const { player, q } = setup();
    q.playAll([track("a"), track("b")]);
    q.addToQueue(track("mine"));
    q.playAll([track("x"), track("y")]);
    expect(now(q)).toBe("x");
    expect(next(q)).toEqual(["mine", "y"]);
    expect(player.calls).toEqual(["load a", "load x"]);
  });

  it("the songs you added are remembered between runs", () => {
    const { q } = setup();
    q.playAll([track("a"), track("b")]);
    q.addToQueue(track("mine"));
    const saved = q.snapshot();
    expect(saved.queued).toEqual([1]);
    const { q: again } = setup();
    again.restore(saved);
    again.addToQueue(track("more"));
    expect(next(again)).toEqual(["mine", "more", "b"]);
  });

  it("shuffle-all turns shuffle on and plays the whole list in a random order", () => {
    const { q } = setup(); // random() = 0.5
    q.playAll(["p", "q", "r", "s"].map(track), { shuffle: true });
    expect(q.getState().shuffle).toBe(true);
    expect([now(q), ...next(q)].sort()).toEqual(["p", "q", "r", "s"]);
  });

  it("shuffle plays songs not heard recently first, and what was just heard last", () => {
    const heard: Record<string, number> = { p: 300, r: 100, s: 200 };
    const q = new QueueController(new FakePlayer(), () => 0.5, (t) => heard[t.sourceId]);
    q.playAll(["p", "q", "r", "s", "t"].map(track), { shuffle: true });
    const order = [now(q), ...next(q)];
    expect(order.slice(0, 2).sort()).toEqual(["q", "t"]); // not heard recently
    expect(order.slice(3)).toEqual(["s", "p"]); // the most recently heard, least recent first
  });

  it("a repeated shuffled queue gets a new order each round, starting with what was heard longest ago", () => {
    const heard: Record<string, number> = {};
    let clock = 0;
    const player = new FakePlayer();
    const q = new QueueController(player, Math.random, (t) => heard[t.sourceId]);
    q.setRepeat("queue");
    q.playAll(["a", "b", "c", "d"].map(track), { shuffle: true });
    const round1 = [now(q), ...next(q)];
    for (let i = 0; i < 4; i++) {
      heard[now(q)!] = ++clock;
      q.next();
    }
    const round2 = [now(q), ...next(q)];
    expect([...round2].sort()).toEqual(["a", "b", "c", "d"]);
    expect(round2.slice(2)).toEqual(round1.slice(2)); // the newer half keeps last round's order...
    expect(round2.at(-1)).toBe(round1.at(-1)); // ...so the song just heard comes last
  });

  it("play all after shuffle-all plays in order again only if shuffle was turned off", () => {
    const { q } = setup();
    q.playAll(["p", "q", "r"].map(track), { shuffle: true });
    q.playAll(["p", "q", "r"].map(track), { shuffle: false });
    expect(q.getState().shuffle).toBe(false);
    expect([now(q), ...next(q)]).toEqual(["p", "q", "r"]);
  });

  it("play all can start part-way through a list", () => {
    const { q } = setup();
    q.playAll(["p", "q", "r", "s"].map(track), { start: 2 });
    expect([now(q), ...next(q)]).toEqual(["r", "s"]);
  });

  it("add all queues without interrupting; an idle queue starts", () => {
    const { player, q } = setup();
    q.addAllToQueue([track("x"), track("y")]);
    expect(player.calls).toEqual(["load x"]);
    q.addAllToQueue([track("z")]);
    expect(next(q)).toEqual(["y", "z"]);
    expect(player.calls).toEqual(["load x"]);
    q.playAll([]);
    q.addAllToQueue([]);
    expect(player.calls).toEqual(["load x"]);
  });

  it("notifies subscribers on change, not on no-ops", () => {
    const { q } = setup();
    let notified = 0;
    q.subscribe(() => notified++);
    q.playNow(track("a"));
    expect(notified).toBe(1);
    q.jumpTo("missing");
    q.clearUpcoming(); // nothing upcoming
    q.jumpTo(current(q.getState())!.uid);
    q.remove(current(q.getState())!.uid); // current can't be removed
    expect(notified).toBe(1);
  });
});
