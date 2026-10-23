// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const song = (id: string, artist: string) => ({
  source: "youtube", sourceId: id, title: `Song ${id}`, artist, album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null,
  artistRefs: [{ name: artist, id: null }],
});
const SAVED = {
  version: 2,
  generatedAt: Date.now() - 60_000,
  recommended: [song("r1", "Radiohead"), song("r2", "Portishead")],
  becauseYouListen: { artist: "Radiohead", tracks: [song("b1", "Thom Yorke")] },
  moreLikeThis: { seed: song("seed", "Radiohead"), tracks: [song("m1", "Atoms For Peace")] },
  discover: [song("d1", "Burial")],
  rediscover: [song("old1", "Radiohead")],
  newReleases: { fromYourArtists: [{ id: "MPREb_n1", title: "New Album", kind: "Album", year: "2026", artworkUrl: null, artist: "Radiohead" }], albums: [], singles: [], trending: [] },
  shown: {},
};
const calls: string[] = [];
const prepared: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    calls.push(command);
    if (command === "state_get" && args.key === "recommendations") return SAVED;
    if (command === "player_prepare") {
      prepared.push((args.track as { sourceId: string }).sourceId);
      return new Promise(() => {});
    }
    if (command === "recommendation_signals") return [];
    if (command === "source_discover") return { newReleases: [], trending: [], topSongs: [] };
    if (command === "library_list") return [];
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));
afterEach(cleanup);

describe("Home", () => {
  it("shows every recommendation section from the saved set; a tile plays its shelf from there", async () => {
    const { HomeView } = await import("./HomeView");
    render(<HomeView onNavigate={() => {}} />);
    for (const title of ["Recommended for you", "Because you listen to Radiohead", "More like Song seed", "Discover", "Rediscover", "New releases"]) {
      expect(await screen.findByRole("region", { name: title })).toBeTruthy();
    }
    expect(calls).not.toContain("recommendation_signals"); // fresh: not rebuilt on opening Home
    fireEvent.click(within(screen.getByRole("region", { name: "Recommended for you" })).getByRole("button", { name: "Play Song r2" }));
    await waitFor(() => expect(prepared).toEqual(["r2"]));
  }, 15_000); // the first import of the whole Home page is slow when every test file runs at once

  it("Refresh rebuilds them", async () => {
    const { HomeView } = await import("./HomeView");
    render(<HomeView onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls).toContain("recommendation_signals"));
  });
});
