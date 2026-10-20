import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
const { createSponsorBlock, skipAt, UNDO_WINDOW_MS } = await import("./sponsorBlock");
import type { PlayerState } from "./types";
import type { SkipSegment } from "./sponsorBlock";

const seg = (start: number, end: number, category = "sponsor", videoDuration: number | null = 600): SkipSegment => ({ start, end, category, videoDuration });

describe("which part to skip", () => {
  const parts = [seg(30, 60), seg(100, 100.5), seg(200, 230, "selfpromo", 900)];
  it("inside a part, skip it; before, after or near its end, don't", () => {
    expect(skipAt(parts, 29.9, 600, new Set())).toBeNull();
    expect(skipAt(parts, 30, 600, new Set())).toBe(0);
    expect(skipAt(parts, 59.6, 600, new Set())).toBeNull(); // nothing left to skip
    expect(skipAt(parts, 61, 600, new Set())).toBeNull();
  });
  it("parts chosen to be heard, too short to matter, or marked on another cut aren't skipped", () => {
    expect(skipAt(parts, 40, 600, new Set([0]))).toBeNull();
    expect(skipAt(parts, 100.1, 600, new Set())).toBeNull();
    expect(skipAt(parts, 210, 600, new Set())).toBeNull(); // marked on a 15-minute upload
    expect(skipAt(parts, 210, 0, new Set())).toBe(2); // length unknown: trusted
  });
});

function setup(found: SkipSegment[] = [seg(30, 60)]) {
  let state: PlayerState = {
    track: { source: "youtube", sourceId: "abcdefghijk", title: "Ep 1", artist: null, album: null, durationMs: 600_000, artworkUrl: null, sourceUrl: null },
    status: "playing", positionSec: 0, durationSec: 600, volume: 1, muted: false, error: null, buffering: false, bufferedSec: 0, playId: 1,
  };
  const listeners = new Set<() => void>();
  const seeks: number[] = [];
  let clock = 0;
  let enabled = true;
  const timers: (() => void)[] = [];
  const player = {
    getState: () => state,
    subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
    seek: async (sec: number) => void seeks.push(sec),
  };
  const sb = createSponsorBlock({
    player,
    segments: async () => found,
    enabled: () => enabled,
    now: () => clock,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  sb.start();
  const at = (positionSec: number, patch: Partial<PlayerState> = {}) => {
    state = { ...state, positionSec, ...patch };
    listeners.forEach((l) => l());
  };
  return { sb, at, seeks, timers, later: (ms: number) => (clock += ms), disable: () => (enabled = false) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("SponsorBlock while playing", () => {
  it("jumps over a marked part and offers to play it for a moment", async () => {
    const { sb, at, seeks } = setup();
    await flush();
    at(10);
    at(30.4);
    expect(seeks).toEqual([60]);
    expect(sb.getNotice()).toEqual({ category: "sponsor", from: 30, until: UNDO_WINDOW_MS });
  });

  it("Play it goes back to where the skip started, and that part then plays", async () => {
    const { sb, at, seeks } = setup();
    await flush();
    at(31);
    sb.playSkipped();
    expect(seeks).toEqual([60, 30]);
    expect(sb.getNotice()).toBeNull();
    at(31);
    at(45);
    expect(seeks).toEqual([60, 30]); // not skipped again
  });

  it("the offer ends after its window", async () => {
    const { sb, at, seeks, timers, later } = setup();
    await flush();
    at(31);
    later(UNDO_WINDOW_MS + 1);
    sb.playSkipped(); // too late
    expect(seeks).toEqual([60]);
    timers.forEach((t) => t());
    expect(sb.getNotice()).toBeNull();
  });

  it("a new play of the song skips again; switched off, nothing is skipped", async () => {
    const { at, seeks, disable } = setup();
    await flush();
    at(31);
    at(0, { playId: 2 });
    await flush();
    at(31);
    expect(seeks).toEqual([60, 60]);
    disable();
    at(0, { playId: 3 });
    await flush();
    at(31);
    expect(seeks).toEqual([60, 60]);
  });

  it("no SponsorBlock (offline): everything plays", async () => {
    const { at, seeks } = setup([]);
    await flush();
    at(31);
    expect(seeks).toEqual([]);
  });
});
