import { describe, expect, it } from "vitest";
import type { PlayerState } from "../player/types";
import type { SourceTrack } from "../sources";
import { connectRecovery, MAX_CONSECUTIVE_SKIPS, RETRY_DELAYS_MS } from "./recovery";

const song = (id: string) => ({ source: "youtube", sourceId: id, title: `Song ${id}` }) as SourceTrack;

function setup(canAutoSkip = true) {
  let state: PlayerState = {
    track: null, status: "idle", positionSec: 0, durationSec: 0, volume: 1, muted: false, error: null,
    buffering: false, bufferedSec: 0, playId: 0,
  };
  const listeners: (() => void)[] = [];
  const log: string[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  let entry = "e1";
  let playId = 0;
  const set = (patch: Partial<PlayerState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  connectRecovery({
    player: {
      getState: () => state,
      subscribe: (l) => (listeners.push(l), () => {}),
      retry: async () => void log.push("retry"),
    },
    queue: {
      currentId: () => entry,
      canAutoSkip: () => canAutoSkip,
      skipCurrent: () => void log.push("skip"),
    },
    notify: (m) => void log.push(`notice: ${m}`),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimer: () => {},
  });
  return {
    log,
    timers,
    fail(code: string, id = "a") {
      set({ track: song(id), status: "error", error: { code: code as never, message: "x" }, playId: ++playId });
    },
    playing: () => set({ status: "playing", error: null }),
    /** Another update while still in the same error (e.g. a volume change). */
    nudge: () => set({ volume: state.volume === 1 ? 0.9 : 1 }),
    moveTo: (e: string) => (entry = e),
    runTimers() {
      const due = timers.splice(0);
      due.forEach((t) => t.fn());
    },
  };
}

describe("recovery", () => {
  it("skips an unavailable song reached automatically, with a message", () => {
    const r = setup();
    r.fail("not_found");
    expect(r.log).toEqual(['notice: Skipped "Song a": it\'s no longer available.', "skip"]);
  });

  it("doesn't skip a song the user chose directly; the error stays", () => {
    const r = setup(false);
    r.fail("not_found");
    expect(r.log).toEqual([]);
  });

  it("stops after a run of unplayable songs, saying so once", () => {
    const r = setup();
    for (let i = 0; i < MAX_CONSECUTIVE_SKIPS + 2; i++) r.fail("blocked", `s${i}`);
    expect(r.log.filter((l) => l === "skip")).toHaveLength(MAX_CONSECUTIVE_SKIPS);
    expect(r.log.filter((l) => l.startsWith("notice: Stopped"))).toEqual(["notice: Stopped: 3 songs in a row couldn't be played."]);
  });

  it("a song that plays resets the run", () => {
    const r = setup();
    r.fail("blocked", "a");
    r.fail("blocked", "b");
    r.playing();
    r.fail("blocked", "c");
    r.fail("blocked", "d");
    expect(r.log.filter((l) => l === "skip")).toHaveLength(4);
  });

  it("network problems are retried with growing waits, then left to the user", () => {
    const r = setup();
    for (let i = 0; i < RETRY_DELAYS_MS.length + 1; i++) {
      r.fail("network");
      r.runTimers();
    }
    expect(r.log).toEqual(["retry", "retry", "retry"]);
    expect(r.timers).toEqual([]);
  });

  it("the waits grow: 2 s, 5 s, 10 s", () => {
    const r = setup();
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      r.fail("timeout");
      waits.push(r.timers[0].ms);
      r.runTimers();
    }
    expect(waits).toEqual(RETRY_DELAYS_MS);
  });

  it("network problems never skip songs (they'd all fail the same way)", () => {
    const r = setup();
    r.fail("network");
    expect(r.log).not.toContain("skip");
  });

  it("no retry if the user moved on to another song meanwhile", () => {
    const r = setup();
    r.fail("network");
    r.moveTo("e2");
    r.runTimers();
    expect(r.log).toEqual([]);
  });

  it("a new song gets its own retries", () => {
    const r = setup();
    for (let i = 0; i < 3; i++) {
      r.fail("network");
      r.runTimers();
    }
    r.moveTo("e2");
    r.fail("network", "b");
    r.runTimers();
    expect(r.log).toEqual(["retry", "retry", "retry", "retry"]);
  });

  it("the same error is handled once, however many updates follow", () => {
    const r = setup();
    r.fail("not_found");
    r.nudge();
    r.nudge();
    expect(r.log.filter((l) => l === "skip")).toHaveLength(1);
  });
});
