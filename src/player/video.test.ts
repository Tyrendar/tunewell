import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
const { MAX_DRIFT_SEC, createAudioClock, syncVideo, videoMode } = await import("./video");

const video = (currentTime: number, paused = false, seeking = false, playbackRate = 1) => ({ currentTime, paused, seeking, playbackRate });

describe("keeping the video in step with the audio", () => {
  it("leaves a video that's in step alone", () => {
    expect(syncVideo(video(30.04), { positionSec: 30, playing: true })).toEqual({});
    expect(syncVideo(video(30.02, true), { positionSec: 30, playing: false })).toEqual({});
  });

  it("evens out a small drift by playing a little slower or faster, not by jumping (a jump stalls the video)", () => {
    expect(syncVideo(video(30.3), { positionSec: 30, playing: true })).toEqual({ rate: 0.94 });
    expect(syncVideo(video(29.5), { positionSec: 30, playing: true })).toEqual({ rate: 1.1 });
    expect(syncVideo(video(30 + MAX_DRIFT_SEC - 0.01), { positionSec: 30, playing: true }).seekTo).toBeUndefined();
    // Back in step: normal speed again.
    expect(syncVideo(video(30.01, false, false, 1.1), { positionSec: 30, playing: true })).toEqual({ rate: 1 });
    // Paused: put right at once (nothing moves, so the jump isn't seen).
    expect(syncVideo(video(30.3, true), { positionSec: 30, playing: false })).toEqual({ seekTo: 30 });
    // Sound effects slow the audio down: the video follows at the same speed.
    expect(syncVideo(video(30.04), { positionSec: 30, playing: true, speed: 0.85 })).toEqual({ rate: 0.85 });
    expect(syncVideo(video(30.3, false, false, 0.85), { positionSec: 30, playing: true, speed: 0.85 })).toEqual({ rate: 0.799 });
  });

  it("the audio's position between its updates is worked out from the time passed", () => {
    let now = 0;
    const audioAt = createAudioClock(() => now);
    expect(audioAt({ positionSec: 10, playing: true })).toBe(10);
    now = 400;
    expect(audioAt({ positionSec: 10, playing: true })).toBeCloseTo(10.4);
    expect(audioAt({ positionSec: 10, playing: false })).toBe(10); // paused: where it is
    now = 500;
    expect(audioAt({ positionSec: 10.5, playing: true })).toBe(10.5); // a new position: from there
    now = 9000;
    expect(audioAt({ positionSec: 10.5, playing: true })).toBe(12.5); // no news for long: at most 2 s on
  });

  it("plays and pauses with the audio", () => {
    expect(syncVideo(video(10, true), { positionSec: 10, playing: true })).toEqual({ play: true });
    expect(syncVideo(video(10, false), { positionSec: 10, playing: false })).toEqual({ pause: true });
  });

  it("jumps to the audio after a seek or a drift, a little ahead while playing", () => {
    expect(syncVideo(video(0), { positionSec: 1800, playing: true })).toEqual({ seekTo: 1800.25 });
    expect(syncVideo(video(100, true), { positionSec: 40, playing: false })).toEqual({ seekTo: 40 });
  });

  it("doesn't move a video that is still loading its last jump", () => {
    expect(syncVideo(video(0, false, true), { positionSec: 1800, playing: true })).toEqual({});
    expect(syncVideo(video(0, false, true, 1.1), { positionSec: 0.5, playing: true })).toEqual({});
  });
});

describe("video mode", () => {
  it("switches on and back to audio only, telling listeners", () => {
    const changes: boolean[] = [];
    const stop = videoMode.subscribe(() => changes.push(videoMode.get()));
    videoMode.toggle();
    videoMode.set(true); // no change: no notice
    videoMode.toggle();
    stop();
    expect(changes).toEqual([true, false]);
  });
});
