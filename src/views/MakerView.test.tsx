// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gatherArtist } from "../mixes/gatherArtist";
import type { ArtistPage, SourceTrack } from "../sources/types";
import { MakerView } from "./MakerView";

const song = (artist: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: `${artist}-${title}`.slice(0, 40), title, artist, album: null, durationMs: null, artworkUrl: null, sourceUrl: null,
});
const songs = (artist: string, n: number) => Array.from({ length: n }, (_, i) => song(artist, `s${i}`));
const page = (id: string, name: string, related: { id: string; name: string }[] = []): ArtistPage => ({
  id, name, description: null, artworkUrl: null, popular: songs(name, 10), albums: [{ id: `${id}-album`, title: "LP", kind: "Album", year: "2000", artworkUrl: null }],
  singles: [], appearsOn: [], related: related.map((r) => ({ ...r, artworkUrl: null })),
});

// Only Rust is faked.
const imported: { name: string; entries: unknown[] }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    switch (command) {
      case "source_get_artist":
        return args.artistId === "UCp" ? page("UCp", "Portishead", [{ id: "UCm", name: "Massive Attack" }]) : page(String(args.artistId), `Artist ${args.artistId}`);
      case "source_get_album":
        return { id: args.albumId, title: "LP", kind: "Album", year: "2000", artistRefs: [], artworkUrl: null, tracks: songs("Portishead", 12).map((t) => ({ ...t, sourceId: `${t.sourceId}-lp`, title: `${t.title} (LP)` })) };
      case "source_similar_tracks":
        return Array.from({ length: 30 }, (_, i) => song(`Like ${i}`, `x${args.sourceId}`));
      case "source_browse":
        return { artists: [] };
      case "recommendation_signals":
        return [];
      case "playlists_import":
        imported.push(args.import as { name: string; entries: unknown[] });
        return { id: 7, name: (args.import as { name: string }).name };
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));

afterEach(cleanup);

describe("what an artist's playlist is made from", () => {
  it("their popular songs and newest album, radios of their best songs, and similar artists' popular songs", async () => {
    const pages: Record<string, ArtistPage> = { UCp: page("UCp", "Portishead", [{ id: "UCm", name: "Massive Attack" }]), UCm: page("UCm", "Massive Attack") };
    const found = await gatherArtist({ name: "Portishead", id: "UCp" }, {
      page: async (ref) => pages[ref.id!],
      album: async () => songs("Portishead", 5).map((t) => ({ ...t, sourceId: `${t.sourceId}-lp` })),
      similar: async (t) => [song("Tricky", t.title)],
    });
    expect(found.name).toBe("Portishead");
    expect(found.songs).toHaveLength(15);
    expect(found.like.map((t) => t.artist)).toEqual(["Tricky", "Tricky", "Massive Attack", "Massive Attack", "Massive Attack", "Massive Attack"]);
  });
});

describe("make a playlist", () => {
  it("from an artist's page: picked, made at the length chosen, and saved with its name", async () => {
    const navigate = vi.fn();
    render(<MakerView artist={{ name: "Portishead", id: "UCp" }} onNavigate={navigate} />);
    expect(screen.getByRole("list", { name: "Picked artists" }).textContent).toContain("Portishead");
    fireEvent.click(screen.getByRole("radio", { name: "25 songs" }));
    fireEvent.click(screen.getByRole("button", { name: "Make playlist" }));
    const name = (await screen.findByDisplayValue("Portishead Mix")) as HTMLInputElement;
    expect(screen.getByRole("listbox", { name: "Portishead Mix" }).querySelectorAll("[role=option]")).toHaveLength(25);

    fireEvent.change(name, { target: { value: "Rainy day" } });
    fireEvent.click(screen.getByRole("button", { name: /Save to my playlists/ }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("playlists", 7));
    expect(imported[0].name).toBe("Rainy day");
    expect(imported[0].entries).toHaveLength(25);
  });

  it("only these artists: no other artists' songs, and the length says when they have fewer", async () => {
    render(<MakerView artist={{ name: "Portishead", id: "UCp" }} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("switch", { name: "Only these artists" }));
    expect(screen.queryByRole("radiogroup", { name: "Mix" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make playlist" }));
    const list = await screen.findByRole("listbox", { name: "Portishead Mix" });
    const rows = [...list.querySelectorAll("[role=option]")];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.textContent!.includes("Portishead"))).toBe(true);
    expect(screen.getByText(/all that were found by this artist/)).toBeTruthy();
  });

  it("an artist can be taken off again; nothing to make without one", () => {
    render(<MakerView artist={{ name: "Portishead", id: "UCp" }} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Portishead" }));
    expect(screen.queryByRole("list", { name: "Picked artists" })).toBeNull();
    expect((screen.getByRole("button", { name: "Make playlist" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
