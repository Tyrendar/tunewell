import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
const { MAX_DRIFT_SEC, syncVideo, videoMode } = await import("./video");

const video = (currentTime: number, paused = false, seeking = false) => ({ currentTime, paused, seeking });

describe("keeping the video in step with the audio", () => {
  it("leaves a video that's in step alone", () => {
    expect(syncVideo(video(30.2), { positionSec: 30, playing: true })).toEqual({});
    expect(syncVideo(video(30 + MAX_DRIFT_SEC - 0.01, true), { positionSec: 30, playing: false })).toEqual({});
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
