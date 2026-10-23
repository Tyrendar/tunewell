// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerState } from "../../player/types";
import { EMPTY_QUEUE, type QueueState } from "../../queue/queue";
import type { SourceTrack } from "../../sources";
import { MobileShell } from "./MobileShell";
import { NavigationContext } from "../../navigation";
import { useAddToPlaylistTrack, addToPlaylist } from "../../playlists/usePlaylists";

// The shell only shows state and calls actions: replace the player and queue with fakes.
const log: string[] = [];
let playerState: PlayerState;
let queueState: QueueState;
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("../../player/usePlayer", () => ({
  usePlayerState: () => playerState,
  playerActions: new Proxy({}, { get: (_t, name) => async () => void log.push(String(name)) }),

  SKIP_SEC: 10,
  skipBy: (sec: number) => void log.push(`skipBy(${sec})`),
}));
vi.mock("../../queue/useQueue", () => ({
  useQueueState: () => queueState,
  queue: new Proxy({}, { get: (_t, name) => () => void log.push(String(name)) }),
}));

const song: SourceTrack = {
  source: "youtube", sourceId: "a", title: "Karma Police", artist: "Radiohead", album: null, durationMs: 262_000, artworkUrl: null, sourceUrl: null,
};
const idle: PlayerState = {
  track: null, status: "idle", positionSec: 0, durationSec: 0, volume: 0.8, muted: false, error: null,
  buffering: false, bufferedSec: 0, playId: 0,
};

const renderShell = (onNavigate = (view: string) => void log.push(`go ${view}`)) =>
  render(
    <MobileShell active="home" onNavigate={onNavigate} mainRef={createRef()}>
      <p>page</p>
    </MobileShell>,
  );

beforeEach(() => {
  log.length = 0;
  playerState = idle;
  queueState = EMPTY_QUEUE;
});
afterEach(cleanup);

describe("MobileShell", () => {
  it("bottom tabs navigate; More opens the remaining pages", () => {
    renderShell();
    expect(screen.getByText("page")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(log).toEqual(["go search", "go settings"]);
    expect(screen.queryByRole("dialog", { name: "More" })).toBeNull();
  });

  it("no mini player until something is playing", () => {
    renderShell();
    expect(screen.queryByRole("button", { name: "Open player" })).toBeNull();
  });

  it("mini player plays/pauses and opens the full player with every control", () => {
    playerState = { ...idle, track: song, status: "playing", positionSec: 61, durationSec: 262, playId: 1 };
    queueState = { ...EMPTY_QUEUE, items: [{ uid: "a", track: song }, { uid: "b", track: { ...song, sourceId: "b" } }], index: 0 };
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Open player" }));
    const player = screen.getByRole("dialog", { name: "Now playing" });
    expect(player.textContent).toContain("1:01");
    expect(player.textContent).toContain("4:22");
    for (const name of ["Shuffle: off", "Previous", "Repeat: off"]) fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(screen.getByRole("button", { name: "Close player" }));
    expect(screen.queryByRole("dialog", { name: "Now playing" })).toBeNull();
    expect(log).toEqual(["togglePlay", "toggleShuffle", "previous", "cycleRepeat"]);
  });

  it("the full player's ⋯ has the song's options, like a list's", () => {
    playerState = { ...idle, track: { ...song, artistRefs: [{ name: "Radiohead", id: "UCradiohead" }] }, status: "playing", durationSec: 262, playId: 1 };
    let picking: SourceTrack | null = null;
    function Picker() {
      picking = useAddToPlaylistTrack();
      return null;
    }
    const went: unknown[] = [];
    render(
      <NavigationContext.Provider value={(...a) => void went.push(a)}>
        <MobileShell active="home" onNavigate={() => {}} mainRef={createRef()}>
          <Picker />
        </MobileShell>
      </NavigationContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open player" }));
    fireEvent.click(screen.getByRole("button", { name: "More options for Karma Police" }));
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent);
    expect(items).toEqual(["Add to playlist…", "Go to Radiohead", "Song info", "Add to favorites", "Exclude from taste profile"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist…" }));
    expect(picking).toMatchObject({ sourceId: "a" });
    addToPlaylist.close();

    // Going to the artist leaves the player for their page.
    fireEvent.click(screen.getByRole("button", { name: "More options for Karma Police" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Go to Radiohead" }));
    expect(went).toEqual([["artist", { name: "Radiohead", id: "UCradiohead" }]]);
    expect(screen.queryByRole("dialog", { name: "Now playing" })).toBeNull();
  });
});
