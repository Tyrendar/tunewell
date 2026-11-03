// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browseApi } from "../browse/browseApi";
import { tileBackground } from "../components/browse/ColorTile";
import { BrowseHome } from "../components/browse/BrowseHome";
import { NavigationContext, type BrowseRef, type NavigateTarget, type ViewId } from "../navigation";
import { BrowseView } from "./BrowseView";

// Only Rust is faked.
const calls: { kind: string; params: Record<string, unknown> }[] = [];
let failGenres = 0;
const show = (id: string, title: string) => ({ id, title, author: null, trackCount: null, artworkUrl: null });
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { kind: string; params: Record<string, unknown> }) => {
    if (command !== "source_browse") return null;
    calls.push(args);
    switch (args.kind) {
      case "genres":
        if (failGenres > 0) {
          failGenres--;
          throw { code: "network", message: "could not reach YouTube Music" };
        }
        return { groups: [
          { title: "Moods & moments", items: [{ id: "m-chill", title: "Chill", color: "#a4c5ff" }] },
          { title: "Genres", items: [{ id: "g-rock", title: "Rock", color: "#ff0000" }, { id: "g-jazz", title: "Jazz", color: null }] },
        ] };
      case "charts":
        return {
          country: args.params.country, countries: ["ZZ", "US", "DE"],
          playlists: [show(`PL-top-${args.params.country}`, `Top 100 ${args.params.country}`)],
          artists: [{ id: "UCa", name: "Artist A", artworkUrl: null, rank: 1, trend: "up" }],
        };
      case "genre":
        return { title: "Rock", shelves: [
          { title: "Featured playlists", playlists: [show("RDrock", "Rock Hits")], albums: [] },
          { title: "Albums", playlists: [], albums: [{ id: "MPREb_x", title: "Meteora", kind: "Album", year: null, artworkUrl: null, artistRefs: [] }] },
        ] };
      case "podcasts":
        return { shows: args.params.topic ? [show("MPSPPLcrime", "Crime Weekly")] : [show("MPSPPLpop", "Popular Show")] };
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));

let navigated: [ViewId, NavigateTarget | undefined][] = [];
const navigate = (view: ViewId, target?: NavigateTarget) => void navigated.push([view, target]);
const withNav = (ui: React.ReactNode) => render(<NavigationContext.Provider value={navigate}>{ui}</NavigationContext.Provider>);

beforeEach(() => {
  calls.length = 0;
  failGenres = 0;
  navigated = [];
  browseApi.clear();
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("browsing on the Search tab", () => {
  it("shows your country's and the world's charts, genres, podcast categories and moods", async () => {
    withNav(<BrowseHome />);
    expect(await screen.findByRole("button", { name: /Top 100 US/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Top 100 ZZ/ })).toBeTruthy();
    const genres = screen.getByRole("list", { name: "Music genres" });
    expect([...genres.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Rock", "Jazz"]);
    expect(screen.getByRole("list", { name: "Podcast categories" }).textContent).toContain("True crime");
    expect(screen.getByRole("list", { name: "Moods & moments" }).textContent).toContain("Chill");

    fireEvent.click(screen.getByRole("button", { name: "Rock" }));
    fireEvent.click(screen.getByRole("button", { name: "True crime" }));
    fireEvent.click(screen.getByRole("button", { name: "See all" }));
    expect(navigated).toEqual([
      ["browse", { page: "genre", id: "g-rock", title: "Rock" }],
      ["browse", { page: "podcasts", id: "true-crime", title: "True crime" }],
      ["browse", { page: "charts", id: "US", title: "Charts" }],
    ]);
  });

  it("offers to try again when genres can't be loaded", async () => {
    failGenres = 1;
    withNav(<BrowseHome />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Rock" })).toBeTruthy();
  });

  it("darkens light colors so white titles stay readable", () => {
    expect(tileBackground("#a4c5ff")).not.toBe("rgb(164 197 255)");
    expect(tileBackground("#1f2937")).toBe("rgb(31 41 55)"); // already dark: as it is
    expect(tileBackground(null, 10)).toBe("hsl(10 45% 32%)");
  });
});

describe("browse pages", () => {
  const open = (browse: BrowseRef) => withNav(<BrowseView browse={browse} onNavigate={navigate} />);

  it("a genre lists its playlists and albums", async () => {
    open({ page: "genre", id: "g-rock", title: "Rock" });
    expect(await screen.findByRole("button", { name: /Rock Hits/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Meteora/ })).toBeTruthy();
    expect(calls).toEqual([{ kind: "genre", params: { genre_id: "g-rock" } }]);
    fireEvent.click(screen.getByRole("button", { name: /Rock Hits/ }));
    expect(navigated.at(-1)).toEqual(["collection", { kind: "playlist", id: "RDrock", title: "Rock Hits" }]);
  });

  it("the charts can be switched to another country, and list the top artists", async () => {
    open({ page: "charts", id: "ZZ", title: "Charts" });
    expect(await screen.findByRole("button", { name: /Top 100 ZZ/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Artist A/ }).textContent).toContain("1");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "DE" } });
    expect(await screen.findByRole("button", { name: /Top 100 DE/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Artist A/ }));
    expect(navigated.at(-1)).toEqual(["artist", { name: "Artist A", id: "UCa" }]);
  });

  it("a podcast category lists shows found for it; popular podcasts need no topic", async () => {
    open({ page: "podcasts", id: "true-crime", title: "True crime" });
    expect(await screen.findByRole("button", { name: /Crime Weekly/ })).toBeTruthy();
    cleanup();
    open({ page: "podcasts", id: "", title: "Popular podcasts" });
    expect(await screen.findByRole("button", { name: /Popular Show/ })).toBeTruthy();
    await waitFor(() => expect(calls.map((c) => c.params)).toEqual([{ topic: "true crime podcast", names: expect.arrayContaining(["Crime Junkie"]) }, {}]));
  });
});
