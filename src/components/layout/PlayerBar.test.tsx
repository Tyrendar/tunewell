// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerState } from "../../player/types";
import { EMPTY_QUEUE, type QueueState } from "../../queue/queue";
import type { SourceTrack } from "../../sources";
import { PlayerBar } from "./PlayerBar";

// The player bar only shows state and calls actions: replace the player and queue with fakes.
const log: string[] = [];
let playerState: PlayerState;
let queueState: QueueState;
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("../../player/usePlayer", () => ({
  usePlayerState: () => playerState,
  playerActions: new Proxy({}, { get: (_t, name) => async (...args: unknown[]) => void log.push(`${String(name)}(${args.join(",")})`) }),

  SKIP_SEC: 10,
  skipBy: (sec: number) => void log.push(`skipBy(${sec})`),
}));
vi.mock("../../queue/useQueue", () => ({
  useQueueState: () => queueState,
  queue: new Proxy({}, { get: (_t, name) => () => void log.push(String(name)) }),
}));

const song = (id: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: id, title, artist: "Radiohead", album: null, durationMs: 262_000, artworkUrl: null, sourceUrl: null,
});
const idle: PlayerState = {
  track: null, status: "idle", positionSec: 0, durationSec: 0, volume: 0.8, muted: false, error: null,
  buffering: false, bufferedSec: 0, playId: 0,
};
const withQueue = (ids: string[], index: number): QueueState => ({
  ...EMPTY_QUEUE, items: ids.map((id) => ({ uid: id, track: song(id, id) })), index,
});

beforeEach(() => {
  log.length = 0;
  playerState = idle;
  queueState = EMPTY_QUEUE;
});
afterEach(cleanup);

describe("PlayerBar", () => {
  it("idle: says so, and the controls that need a song are disabled", () => {
    render(<PlayerBar queueOpen={false} onToggleQueue={() => {}} />);
    expect(screen.getByText("Nothing playing")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("playing: title, artist, times; the buttons drive the player and queue", () => {
    playerState = { ...idle, track: song("a", "Karma Police"), status: "playing", positionSec: 61, durationSec: 262, playId: 1 };
    queueState = withQueue(["a", "b"], 0);
    render(<PlayerBar queueOpen={false} onToggleQueue={() => log.push("queue panel")} />);
    expect(screen.getByText("Karma Police")).toBeTruthy();
    expect(screen.getByText("Radiohead")).toBeTruthy();
    expect(screen.getByText("1:01")).toBeTruthy();
    expect(screen.getByText("4:22")).toBeTruthy();
    for (const name of ["Pause", "Next", "Previous", "Back 10 seconds", "Forward 10 seconds", "Shuffle: off", "Mute"]) fireEvent.click(screen.getByRole("button", { name }));
    expect(log).toEqual(["togglePlay()", "next", "previous", "skipBy(-10)", "skipBy(10)", "toggleShuffle", "toggleMute()"]);
  });

  it("Lyrics opens a panel with the playing song's lyrics, and closes it again", () => {
    playerState = { ...idle, track: song("a", "Karma Police"), status: "playing", positionSec: 61, durationSec: 262, playId: 1 };
    render(<PlayerBar queueOpen={false} onToggleQueue={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Show lyrics" }));
    expect(screen.getByRole("region", { name: "Lyrics" })).toBeTruthy();
    expect(screen.getByText("Looking for lyrics…")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Hide lyrics" })).toHaveLength(2); // the bar's toggle and the panel's close
    fireEvent.click(screen.getByRole("button", { name: "Hide lyrics", pressed: true }));
    expect(screen.queryByRole("region", { name: "Lyrics" })).toBeNull();
  });

  it("Next is disabled on the last song unless the queue repeats", () => {
    playerState = { ...idle, track: song("b", "No Surprises"), status: "playing", durationSec: 200, playId: 1 };
    queueState = withQueue(["a", "b"], 1);
    const { unmount } = render(<PlayerBar queueOpen={false} onToggleQueue={() => {}} />);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    queueState = { ...withQueue(["a", "b"], 1), repeat: "queue" };
    render(<PlayerBar queueOpen={false} onToggleQueue={() => {}} />);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("buffering: tells you it's waiting", () => {
    playerState = { ...idle, track: song("a", "Karma Police"), status: "playing", buffering: true, durationSec: 262, playId: 1 };
    render(<PlayerBar queueOpen={false} onToggleQueue={() => {}} />);
    expect(screen.getByText("Buffering…")).toBeTruthy();
  });

  it("error: shows the message; the main button becomes Retry", () => {
    playerState = {
      ...idle, track: song("a", "Karma Police"), status: "error", durationSec: 262, playId: 1,
      error: { code: "not_found", message: "This video is no longer available" },
    };
    render(<PlayerBar queueOpen={false} onToggleQueue={() => {}} />);
    expect(screen.getByText(/isn't available/)).toBeTruthy();
    // Two ways to retry: the link by the message (left) and the main button (in place of play).
    const [link, main] = screen.getAllByRole("button", { name: "Retry" });
    fireEvent.click(main);
    fireEvent.click(link);
    expect(log).toEqual(["togglePlay()", "retry()"]);
  });
});
