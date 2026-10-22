// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceTrack } from "../../sources";

// The phone's music service, scripted: what's downloaded, what's kept, and what's queued.
let downloaded: string[] = [];
let kept = { favorites: false, playlistIds: [] as number[] };
let pending = 0;
const calls: [string, unknown][] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "cache_downloaded") return downloaded;
    if (command === "offline_kept") return kept;
    if (command === "offline_keep") {
      kept = { ...kept, playlistIds: [...kept.playlistIds, args.playlistId as number] };
      return kept;
    }
    if (command === "offline_sync") return null;
    if (command === "offline_stop") {
      kept = { ...kept, playlistIds: kept.playlistIds.filter((id) => id !== args.playlistId) };
      return kept;
    }
    if (command === "cache_downloads") return { pending, done: 0, failed: 0 };
    if (command === "cache_remove_collection") {
      kept = { favorites: false, playlistIds: [] };
      downloaded = [];
      return { removed: 1, freedBytes: 4 * 1024 ** 2, kept: [{ source: "youtube", sourceId: "b", title: "Bee", by: ["Gym"] }] };
    }
    return null;
  }),
}));
vi.mock("../../platform", () => ({ platform: { hasOfflineDownloads: true, isTouch: true, isAndroid: true } }));
const toasts: string[] = [];
vi.mock("../../lib/toasts", () => ({ toast: { show: (m: string) => void toasts.push(m) } }));

const { DownloadButton, describeRemoval } = await import("./DownloadButton");
const { offline } = await import("../../cache/offline");

const song = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist: "A", album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null,
});
const songs = [song("a"), song("b")];

beforeEach(async () => {
  downloaded = [];
  kept = { favorites: false, playlistIds: [] };
  pending = 0;
  calls.length = 0;
  toasts.length = 0;
  await offline.loadKept();
  await offline.refresh();
});
afterEach(cleanup);

describe("download button", () => {
  it("Download keeps the playlist downloaded (songs added later too)", async () => {
    render(<DownloadButton collection={7} name="Road trip" tracks={songs} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Download/ })));
    expect(calls.some(([c, a]) => c === "offline_keep" && (a as { playlistId: number }).playlistId === 7)).toBe(true);
    expect(toasts).toEqual(["Downloading 2 songs in the background"]);
    await screen.findByRole("button", { name: /Stop downloading \(0 of 2/ });
  });

  it("kept and complete: Downloaded; tapping it asks, then removes the download", async () => {
    kept = { favorites: false, playlistIds: [7] };
    downloaded = ["youtube-a", "youtube-b"];
    await offline.loadKept();
    await offline.refresh();
    render(<DownloadButton collection={7} name="Road trip" tracks={songs} />);
    fireEvent.click(screen.getByRole("button", { name: /^Downloaded/ }));
    const dialog = screen.getByRole("dialog", { name: "Remove download?" });
    expect(dialog.textContent).toMatch(/Road trip/);
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Remove" })));
    await waitFor(() => expect(toasts).toEqual(['Removed 1 song (4 MB). "Bee" stays: Gym keeps it downloaded.']));
    expect(screen.getByRole("button", { name: /Download/ }).textContent?.trim()).toBe("Download");
  });

  it("while songs are still coming, tapping stops at once (no question); the downloaded ones stay", async () => {
    kept = { favorites: false, playlistIds: [7] };
    downloaded = ["youtube-a"];
    pending = 1;
    await offline.loadKept();
    await offline.refresh();
    render(<DownloadButton collection={7} name="Road trip" tracks={songs} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Stop downloading \(1 of 2/ })));
    expect(calls.some(([c, a]) => c === "offline_stop" && (a as { playlistId: number }).playlistId === 7)).toBe(true);
    expect(calls.some(([c]) => c === "cache_remove_collection"), "nothing is deleted").toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toasts).toEqual(["Stopped. 1 of 2 songs stay downloaded."]);
    expect(screen.getByRole("button", { name: /Download/ }).textContent?.trim()).toBe("Download · 1 of 2");
  });

  it("kept but missing songs (added offline, or failed): fetches them when shown", async () => {
    kept = { favorites: false, playlistIds: [7] };
    downloaded = ["youtube-a"];
    await offline.loadKept();
    await offline.refresh();
    render(<DownloadButton collection={7} name="Road trip" tracks={songs} />);
    await waitFor(() => expect(calls.some(([c]) => c === "offline_sync")).toBe(true));
    expect(screen.getByRole("button", { name: /1 of 2/ })).toBeTruthy();
  });
});

describe("what a removal says", () => {
  it("counts, space, and the songs other playlists keep", () => {
    expect(describeRemoval({ removed: 0, freedBytes: 0, kept: [] })).toBe("Nothing was downloaded.");
    expect(
      describeRemoval({
        removed: 3,
        freedBytes: 12 * 1024 ** 2,
        kept: [
          { source: "youtube", sourceId: "a", title: "A", by: ["Gym"] },
          { source: "youtube", sourceId: "b", title: "B", by: ["Gym", "Favorites"] },
        ],
      }),
    ).toBe("Removed 3 songs (12 MB). 2 songs stay: Gym, Favorites keep them downloaded.");
  });
});
