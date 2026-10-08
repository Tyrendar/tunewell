// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import album from "../../contracts/album.json";
import searchAll from "../../contracts/search_all.json";
import preview from "../../contracts/playlist_preview.json";
import { NavigationContext } from "../navigation";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let previousAlbumImport: unknown = null;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "source_search_all") return searchAll;
    if (command === "source_get_playlist") return preview;
    if (command === "source_get_album") return album;
    if (command === "player_prepare") return new Promise(() => {});
    if (command === "playlists_previous_import") return previousAlbumImport;
    if (command === "playlists_import") return { id: 31, name: "OK Computer" };
    if (command === "source_playlist_read_start") return { jobId: "j", playlistId: preview.id };
    if (command === "source_playlist_read_status") return { state: "running", playlistId: preview.id, fetched: 0, tracks: [], skipped: [] };
    return [];
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));
afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe("search filters", () => {
  it("All shows every kind; a filter shows one; arrows move between filters; a playlist opens", async () => {
    const { SearchView } = await import("./SearchView");
    const navigated: unknown[] = [];
    render(
      <NavigationContext.Provider value={(...a) => navigated.push(a)}>
        <SearchView />
      </NavigationContext.Provider>,
    );
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "hiphop" } });
    for (const kind of ["Songs", "Artists", "Playlists", "Albums"]) {
      expect(await screen.findByRole("region", { name: kind }, { timeout: 2000 })).toBeTruthy();
    }

    const tabs = screen.getByRole("tablist", { name: "Show" });
    fireEvent.click(within(tabs).getByRole("tab", { name: "Playlists" }));
    expect(within(tabs).getByRole("tab", { name: "Playlists" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("region", { name: "Songs" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Artists" })).toBeNull();
    expect(screen.getByRole("region", { name: "Playlists" })).toBeTruthy();

    fireEvent.keyDown(tabs, { key: "ArrowLeft" }); // Playlists → Albums
    expect(within(tabs).getByRole("tab", { name: "Albums" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs, { key: "ArrowRight" });

    fireEvent.click(screen.getByRole("button", { name: /Hip Hop Classics/ }));
    expect(navigated).toEqual([["collection", { kind: "playlist", id: preview.id, title: "Hip Hop Classics" }]]);
  });
});

describe("browsing a playlist or album from search", () => {
  it("a playlist: its songs, a preview note, Play, and Save starts the full import", async () => {
    const { CollectionView } = await import("./CollectionView");
    const navigated: unknown[] = [];
    render(<CollectionView onNavigate={(...a) => navigated.push(a)} collection={{ kind: "playlist", id: preview.id, title: "Hip Hop Classics" }} />);
    expect(await screen.findByText("Juicy")).toBeTruthy();
    expect(screen.getByText(/Showing the first 1 songs/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(calls.some((c) => c.command === "player_prepare")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /Save to my playlists/ }));
    expect(navigated).toEqual([["import-youtube"]]);
    await waitFor(() => expect(calls.find((c) => c.command === "source_playlist_read_start")?.args).toEqual({ link: `https://www.youtube.com/playlist?list=${preview.id}` }));
  });

  it("an album: Save makes a playlist; saving it again opens the one already saved", async () => {
    const { CollectionView } = await import("./CollectionView");
    const navigated: unknown[] = [];
    const { unmount } = render(<CollectionView onNavigate={(...a) => navigated.push(a)} collection={{ kind: "album", id: album.id, title: "OK Computer" }} />);
    fireEvent.click(await screen.findByRole("button", { name: /Save to my playlists/ }));
    await waitFor(() => expect(navigated).toEqual([["playlists", 31]]));
    expect(calls.find((c) => c.command === "playlists_import")?.args.import).toMatchObject({ name: "OK Computer", originSource: "youtube", originId: album.id });
    unmount();

    calls.length = 0;
    previousAlbumImport = { id: 31, name: "OK Computer", matches: [] };
    navigated.length = 0;
    render(<CollectionView onNavigate={(...a) => navigated.push(a)} collection={{ kind: "album", id: album.id, title: "OK Computer" }} />);
    fireEvent.click(await screen.findByRole("button", { name: /Save to my playlists/ }));
    await waitFor(() => expect(navigated).toEqual([["playlists", 31]]));
    expect(calls.some((c) => c.command === "playlists_import")).toBe(false);
  });
});
