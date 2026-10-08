// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import done from "../../contracts/youtube_playlist.json";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let polls = 0;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "source_playlist_read_start") {
      if (!String(args.link).includes("list=")) throw { code: "invalid_request", message: "That link is to a single video, not a playlist." };
      return { jobId: "job1", playlistId: done.playlistId };
    }
    if (command === "source_playlist_read_status") {
      return polls++ === 0 ? { ...done, state: "running", fetched: 1, tracks: [], skipped: [] } : done;
    }
    if (command === "playlists_previous_import") return null;
    if (command === "playlists_import") return { id: 12, name: (args.import as { name: string }).name, trackCount: 2 };
    return [];
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));
afterEach(cleanup);

describe("Add a YouTube playlist", () => {
  it("a link that isn't a playlist says why", async () => {
    const { ImportYouTubeView } = await import("./ImportYouTubeView");
    render(<ImportYouTubeView onNavigate={() => {}} />);
    fireEvent.change(screen.getByLabelText("YouTube playlist link"), { target: { value: "https://youtu.be/kpkpkpkpkp1" } });
    fireEvent.click(screen.getByRole("button", { name: "Read playlist" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That link is to a single video, not a playlist.");
  });

  it("paste → progress → review (songs, unavailable with reasons) → import with cover → opens the playlist", async () => {
    const { ImportYouTubeView } = await import("./ImportYouTubeView");
    const navigated: unknown[] = [];
    render(<ImportYouTubeView onNavigate={(...a) => navigated.push(a)} />);
    fireEvent.change(screen.getByLabelText("YouTube playlist link"), { target: { value: `https://www.youtube.com/playlist?list=${done.playlistId}` } });
    fireEvent.click(screen.getByRole("button", { name: "Read playlist" }));
    expect(await screen.findByText(/Reading/)).toBeTruthy(); // progress while the service reads

    const summary = await screen.findByLabelText("Import summary", {}, { timeout: 3000 });
    const count = (label: string) => within(summary).getByText(label).nextElementSibling!.textContent;
    expect([count("Songs"), count("Unavailable"), count("Repeated")]).toEqual(["2", "1", "0"]);
    expect(within(screen.getByRole("region", { name: "Unavailable videos" })).getByText("private")).toBeTruthy();
    expect((screen.getByLabelText("Playlist name") as HTMLInputElement).value).toBe("Road trip");

    fireEvent.click(screen.getByRole("button", { name: "Import 2 songs" }));
    await waitFor(() => expect(navigated).toEqual([["playlists", 12]]));
    const sent = calls.find((c) => c.command === "playlists_import")!.args.import as Record<string, unknown>;
    expect(sent).toMatchObject({ originSource: "youtube", originId: done.playlistId, coverUrl: done.artworkUrl, description: "Songs for the car" });
  });
});
