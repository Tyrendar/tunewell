import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources";
import type { PlayerState } from "../player/types";
import { PlayTracker, playThresholdSec, type TrackedPlayer, type TrackerApi } from "./PlayTracker";
import type { LibraryTrack, PlayRecorded } from "./types";

const song = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist: null, album: null, durationMs: 200_000, artworkUrl: null, sourceUrl: null,
});

class FakePlayer implements TrackedPlayer {
  state: PlayerState = {
    track: null, status: "idle", positionSec: 0, durationSec: 0, volume: 1, muted: false, error: null,
    buffering: false, bufferedSec: 0, playId: 0,
  };
  private listeners: (() => void)[] = [];
  private ended: (() => void)[] = [];
  getState = () => this.state;
  subscribe = (l: () => void) => (this.listeners.push(l), () => {});
  onEnded = (l: () => void) => (this.ended.push(l), () => {});
  set(patch: Partial<PlayerState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
  load(track: SourceTrack, durationSec = 200) {
    this.set({ track, status: "loading", positionSec: 0, durationSec, playId: this.state.playId + 1 });
  }
  /** Plays from the current position to `to`, in 0.25 s ticks like timeupdate. */
  listen(to: number) {
    this.set({ status: "playing" });
    for (let p = this.state.positionSec + 0.25; p <= to + 1e-9; p += 0.25) this.set({ positionSec: p });
  }
  end() {
    this.set({ status: "ready" });
    this.ended.forEach((l) => l());
  }
}

class FakeApi implements TrackerApi {
  calls: string[] = [];
  /** History updates as [historyId, listened seconds, completed]. */
  updates: [number, number, boolean][] = [];
  counted: { startedAt: number; listenedSec: number }[] = [];
  failSave = false;
  private nextHistory = 100;
  async trackStarted(t: SourceTrack) {
    this.calls.push(`save ${t.sourceId}`);
    if (this.failSave) throw new Error("db down");
    return { id: 7 } as LibraryTrack;
  }
  async playCounted(id: number, startedAt: number, listenedMs: number): Promise<PlayRecorded> {
    this.calls.push(`count ${id}`);
    this.counted.push({ startedAt, listenedSec: listenedMs / 1000 });
    return { track: { id } as LibraryTrack, historyId: this.nextHistory++ };
  }
  async historyUpdate(historyId: number, listenedMs: number, completed: boolean) {
    this.updates.push([historyId, Math.round(listenedMs / 1000), completed]);
  }
  skips: [number, number][] = [];
  async recordSkip(trackId: number, listenedMs: number) {
    this.skips.push([trackId, Math.round(listenedMs / 1000)]);
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const player = new FakePlayer();
  const api = new FakeApi();
  let changes = 0;
  let clock = 1_000_000;
  new PlayTracker(player, api, () => changes++, () => clock);
  return { player, api, changes: () => changes, setClock: (t: number) => (clock = t) };
}

describe("playThresholdSec", () => {
  it("is 30 s, or half of a shorter song, or 30 s when the length is unknown", () => {
    expect(playThresholdSec(240)).toBe(30);
    expect(playThresholdSec(40)).toBe(20);
    expect(playThresholdSec(0)).toBe(30);
  });
});

describe("PlayTracker", () => {
  it("saves a track when it starts playing, not when it merely loads", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    await settle();
    expect(api.calls).toEqual([]);
    player.listen(0.25);
    await settle();
    expect(api.calls).toEqual(["save a"]);
  });

  it("a track that never plays (e.g. blocked) is never saved", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.set({ status: "error" });
    await settle();
    expect(api.calls).toEqual([]);
  });

  it("counts a play once after 30 s of listening, not before, and only once", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(29.5);
    await settle();
    expect(api.calls).toEqual(["save a"]);
    player.listen(31);
    player.listen(120);
    await settle();
    expect(api.calls).toEqual(["save a", "count 7"]);
  });

  it("seeking forward isn't listening", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(5);
    player.set({ positionSec: 150 }); // seek
    player.listen(160);
    await settle();
    expect(api.calls).toEqual(["save a"]); // 5 + 10 s heard: not yet a play
  });

  it("paused and buffering time don't count", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(20);
    player.set({ status: "ready" });
    player.set({ positionSec: 20.25 }); // stray update while paused
    player.set({ status: "playing", buffering: true });
    player.set({ positionSec: 21 });
    player.set({ buffering: false });
    player.listen(29);
    await settle();
    expect(api.calls).toEqual(["save a"]);
  });

  it("short songs count at half their length", async () => {
    const { player, api } = setup();
    player.load(song("a"), 20);
    player.listen(10);
    await settle();
    expect(api.calls).toEqual(["save a", "count 7"]);
  });

  it("playing the same song again is a new play", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(31);
    await settle(); // real plays are minutes apart
    player.load(song("a"));
    player.listen(31);
    await settle();
    expect(api.calls).toEqual(["save a", "count 7", "save a", "count 7"]);
  });

  it("each loop with repeat-track counts as a play", async () => {
    const { player, api } = setup();
    player.load(song("a"), 40);
    player.listen(40);
    player.end();
    player.set({ positionSec: 0 });
    player.listen(40);
    await settle();
    expect(api.calls).toEqual(["save a", "count 7", "count 7"]);
  });

  it("a failed save doesn't break anything and isn't counted", async () => {
    const { player, api } = setup();
    api.failSave = true;
    const quiet = console.error;
    console.error = () => {};
    try {
      player.load(song("a"));
      player.listen(31);
      await settle();
    } finally {
      console.error = quiet;
    }
    expect(api.calls).toEqual(["save a"]);
  });

  it("history starts at the moment playback began, with what was heard so far", async () => {
    const { player, api, setClock } = setup();
    player.load(song("a"));
    setClock(5000);
    player.listen(0.25); // first real playback
    setClock(9999);
    player.listen(30);
    await settle();
    expect(api.counted).toEqual([{ startedAt: 5000, listenedSec: 30 }]);
  });

  it("keeps the history entry up to date every 30 s of listening", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(30);
    await settle();
    player.listen(59);
    await settle();
    expect(api.updates).toEqual([]);
    player.listen(61);
    await settle();
    expect(api.updates).toEqual([[100, 60, false]]);
  });

  it("moving on after the play counted closes the entry as not completed", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(45);
    await settle();
    player.load(song("b"));
    await settle();
    expect(api.updates).toEqual([[100, 45, false]]);
  });

  it("a song that plays to its end is marked completed", async () => {
    const { player, api } = setup();
    player.load(song("a"), 40);
    player.listen(40);
    await settle();
    player.end();
    await settle();
    expect(api.updates).toEqual([[100, 40, true]]);
  });

  it("each repeat-track loop gets its own history entry", async () => {
    const { player, api } = setup();
    player.load(song("a"), 40);
    player.listen(40);
    await settle();
    player.end();
    player.set({ positionSec: 0 });
    player.listen(40);
    await settle();
    player.end();
    await settle();
    expect(api.updates).toEqual([
      [100, 40, true],
      [101, 40, true],
    ]);
  });

  it("listens below the threshold leave no history at all", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(10);
    player.load(song("b"));
    player.set({ track: null, status: "idle" });
    await settle();
    expect(api.counted).toEqual([]);
    expect(api.updates).toEqual([]);
  });

  it("moving on before a song counts records a skip, with how much was heard", async () => {
    const { player, api } = setup();
    player.load(song("a"));
    player.listen(8);
    player.load(song("b")); // next, after 8 s
    await settle();
    expect(api.skips).toEqual([[7, 8]]);
  });

  it("not skips: a counted play, a song that failed, one that never started, or the app closing", async () => {
    const counted = setup();
    counted.player.load(song("a"));
    counted.player.listen(31);
    counted.player.load(song("b"));
    const failed = setup();
    failed.player.load(song("a"));
    failed.player.listen(3);
    failed.player.set({ status: "error" });
    failed.player.load(song("b"));
    const neverStarted = setup();
    neverStarted.player.load(song("a"));
    neverStarted.player.load(song("b"));
    const closing = setup();
    closing.player.load(song("a"));
    closing.player.listen(5); // the app closes here: no further events
    await settle();
    expect([counted.api.skips, failed.api.skips, neverStarted.api.skips, closing.api.skips]).toEqual([[], [], [], []]);
  });

  it("tells the library views to refresh after saving and after counting", async () => {
    const { player, changes } = setup();
    player.load(song("a"));
    player.listen(1);
    await settle();
    expect(changes()).toBe(1);
    player.listen(31);
    await settle();
    expect(changes()).toBe(2);
  });
});
