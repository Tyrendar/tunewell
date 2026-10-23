// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceTrack } from "../../sources";

// Rust is faked: "Workout" has the song twice, "Chill" doesn't have it.
const added: number[] = [];
let holdings: { playlistId: number; name: string; times: number }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    const summary = (id: number, name: string, trackCount: number) => ({ id, name, createdAt: 1, updatedAt: 1, lastPlayedAt: null, trackCount, coverUrls: [] });
    if (command === "playlists_list") return [summary(1, "Workout", 3), summary(2, "Chill", 5)];
    if (command === "playlists_containing") return holdings;
    if (command === "playlists_add_track") {
      added.push(args.playlistId as number);
      return summary(args.playlistId as number, args.playlistId === 1 ? "Workout" : "Chill", 6);
    }
    return null;
  }),
}));

const song = { source: "youtube", sourceId: "abc", title: "Karma Police", artist: "Radiohead" } as SourceTrack;

beforeEach(() => {
  added.length = 0;
  holdings = [{ playlistId: 1, name: "Workout", times: 2 }];
});
afterEach(async () => {
  const { addToPlaylist } = await import("../../playlists/usePlaylists");
  act(() => addToPlaylist.close());
  cleanup();
});

async function open() {
  const { AddToPlaylistDialog } = await import("./AddToPlaylistDialog");
  const { addToPlaylist } = await import("../../playlists/usePlaylists");
  render(<AddToPlaylistDialog />);
  act(() => addToPlaylist.open(song));
  await screen.findByRole("button", { name: /Chill/ });
}

describe("add to playlist", () => {
  it("says which playlists have the song already; adding it there again asks first", async () => {
    await open();
    expect((await screen.findByRole("status")).textContent).toBe("Already in Workout.");
    expect(screen.getByRole("button", { name: /Workout/ }).textContent).toContain("has it 2 times");
    expect(screen.getByRole("button", { name: /Chill/ }).textContent).not.toContain("has it");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Workout/ })));
    expect(screen.getByText(/is already in Workout \(2 times\)\. Add it again\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(added).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Add anyway adds it; a playlist without it adds straight away", async () => {
    await open();
    await screen.findByRole("status");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Workout/ })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add anyway" })));
    await waitFor(() => expect(added).toEqual([1]));
    cleanup();

    await open();
    await screen.findByRole("status");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Chill/ })));
    await waitFor(() => expect(added).toEqual([1, 2]));
  });

  it("a song in no playlist: no warning", async () => {
    holdings = [];
    await open();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Workout/ })));
    await waitFor(() => expect(added).toEqual([1]));
    expect(screen.queryByText(/Already in/)).toBeNull();
  });
});
