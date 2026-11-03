// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browseApi } from "../browse/browseApi";
import { interleave, TasteView } from "./TasteView";

// Only Rust is faked.
const state = new Map<string, unknown>();
const calls: { command: string; args: Record<string, unknown> }[] = [];
const artist = (id: string, name: string) => ({ id, name, artworkUrl: null });
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    calls.push({ command, args });
    switch (command) {
      case "state_get":
        return state.get(args.key as string) ?? null;
      case "state_set":
        state.set(args.key as string, args.value);
        return null;
      case "source_browse": {
        const params = args.params as Record<string, unknown>;
        if (args.kind === "artists") return { artists: (params.names as string[]).map((n) => artist(`id-${n}`, n)) };
        if (args.kind === "charts") return { country: "ZZ", countries: [], playlists: [], artists: [{ ...artist("id-Star", "Star"), rank: 1, trend: null }] };
        return null;
      }
      case "source_search_all":
        return { songs: [], artists: [artist("id-Found", "Found Artist")], albums: [], playlists: [] };
      case "source_get_artist":
        return { id: args.artistId, name: String(args.artistId).slice(3), description: null, artworkUrl: null, popular: [], albums: [], singles: [], appearsOn: [],
                 related: [artist("id-Related", "Related One")] };
      case "recommendation_signals":
        return [];
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));

const navigate = vi.fn();
beforeEach(() => {
  calls.length = 0;
  browseApi.clear();
  navigate.mockClear();
});
afterEach(cleanup);

describe("your taste", () => {
  it("names come from each genre in turn, without repeats", () => {
    expect(interleave([["a", "b", "c"], ["x", "a"], ["y"]], 5)).toEqual(["a", "x", "y", "b", "c"]);
  });

  it("suggests what's popular until you pick genres, then the genres' artists; picks are saved", async () => {
    render(<TasteView onNavigate={navigate} />);
    expect(await screen.findByRole("button", { name: /Star/ })).toBeTruthy();
    expect(screen.getByText("Popular now")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Jazz" }));
    expect(await screen.findByRole("button", { name: /Miles Davis/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Jazz/ }).getAttribute("aria-pressed")).toBe("true");
    expect(state.get("liked_genres")).toEqual([{ tag: "jazz", kind: "genre" }]);
  });

  it("following an artist suggests related ones first; tapping again unfollows; Done refreshes recommendations", async () => {
    render(<TasteView onNavigate={navigate} />); // Jazz is still picked
    fireEvent.click(await screen.findByRole("button", { name: /Miles Davis/ }));
    expect(await screen.findByRole("button", { name: /Related One/ })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("list", { name: "Artists you follow" }).textContent).toContain("Miles Davis"));
    expect((state.get("following") as { artists: { id: string }[] }).artists.map((a) => a.id)).toEqual(["id-Miles Davis"]);
    const suggested = screen.getByRole("list", { name: "Suggested artists" });
    expect(suggested.querySelector("button")!.textContent).toContain("Related One");

    const followed = screen.getByRole("button", { name: "Follow Miles Davis", pressed: true });
    fireEvent.click(followed);
    await waitFor(() => expect(screen.queryByRole("list", { name: "Artists you follow" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(navigate).toHaveBeenCalledWith("home");
    await waitFor(() => expect(calls.some((c) => c.command === "recommendation_signals")).toBe(true));
  });

  it("finds artists by name", async () => {
    render(<TasteView onNavigate={navigate} />);
    fireEvent.change(screen.getByPlaceholderText("Find an artist"), { target: { value: "found" } });
    expect(await screen.findByRole("button", { name: /Found Artist/ }, { timeout: 2000 })).toBeTruthy();
  });
});
