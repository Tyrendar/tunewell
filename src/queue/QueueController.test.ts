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

  it("play all replaces up next and starts the first song", () => {
    const { player, q } = setup();
    q.playNow(track("a"));
    q.addToQueue(track("old"));
    q.playAll([track("x"), track("y")]);
    expect(now(q)).toBe("x");
    expect(next(q)).toEqual(["y"]);
    expect(player.calls).toEqual(["load a", "load x"]);
  });

  it("shuffle-all turns shuffle on and starts somewhere in the list", () => {
    const { q } = setup(); // random() = 0.5
    q.playAll(["p", "q", "r", "s"].map(track), { shuffle: true });
    expect(q.getState().shuffle).toBe(true);
    expect(now(q)).toBe("r"); // floor(0.5 * 4) = 2
    expect([...next(q)].sort()).toEqual(["p", "q", "s"]);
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
