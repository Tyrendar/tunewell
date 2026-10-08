import { describe, expect, it, vi } from "vitest";
// The Python adapter's real search output (contracts/search_result.json), shared with the
// Python and Rust tests. Assigning it to the UI's type makes the type checker refuse to
// build if a field the UI needs is renamed or retyped on the Python side.
import albumContract from "../../contracts/album.json";
import artistContract from "../../contracts/artist_page.json";
import contract from "../../contracts/search_result.json";
import type { Album, ArtistPage, SearchResult } from "./types";

const results: SearchResult[] = contract;
// The type checker refuses to build if the artist page or album shapes drift.
const artistPage: ArtistPage = artistContract;
const album: Album = albumContract;

describe("artist page and album contracts", () => {
  it("are read as the UI's types, with every section present", () => {
    expect(artistPage.name).toBe("Radiohead");
    expect(Object.keys(artistPage).sort()).toEqual(["albums", "appearsOn", "artworkUrl", "description", "id", "name", "popular", "related", "singles"]);
    expect(album.tracks[0].title).toBe("Airbag");
  });
});

describe("search result contract", () => {
  it("has exactly the fields the UI reads (thumbnailUrl is added by Rust)", () => {
    const expected = ["album", "artist", "artistRefs", "artworkUrl", "durationMs", "source", "sourceId", "sourceUrl", "title"];
    for (const r of results) expect(Object.keys(r).sort()).toEqual(expected);
  });
});

// The bridges to Rust turn its errors into the UI's error type; a wrong mapping would
// show the wrong message, or break skip/retry (which go by error code).
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("bridges to Rust", () => {
  it("search: results pass through; Rust errors become SourceErrors with their code", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { tauriSource } = await import("./tauriSource");
    const { SourceError } = await import("./types");
    vi.mocked(invoke).mockResolvedValueOnce(results);
    expect(await tauriSource.search("Radiohead")).toEqual(results);
    vi.mocked(invoke).mockRejectedValueOnce({ code: "blocked", message: "Sign in to confirm" });
    const err = await tauriSource.search("x").catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect([err.code, err.message]).toEqual(["blocked", "Sign in to confirm"]);
  });

  it("an unrecognised code from Rust is a generic source error; a non-Rust failure means unreachable", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { tauriSource } = await import("./tauriSource");
    vi.mocked(invoke).mockRejectedValueOnce({ code: "brand_new_code", message: "?" });
    expect((await tauriSource.search("x").catch((e) => e)).code).toBe("source");
    vi.mocked(invoke).mockRejectedValueOnce("IPC channel closed"); // e.g. no Tauri at all
    expect((await tauriSource.search("x").catch((e) => e)).code).toBe("unavailable");
  });

  it("playback: the whole track is sent; cached flag and URL come back; errors keep their code", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { tauriResolver } = await import("../player/tauriResolver");
    vi.mocked(invoke).mockResolvedValueOnce({ url: "http://127.0.0.1:1/s/x", cached: true });
    expect(await tauriResolver.resolve(results[0])).toEqual({ url: "http://127.0.0.1:1/s/x", cached: true });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("player_prepare", { track: results[0] });
    vi.mocked(invoke).mockRejectedValueOnce({ code: "not_found", message: "removed" });
    expect((await tauriResolver.resolve(results[0]).catch((e) => e)).code).toBe("not_found");
    vi.mocked(invoke).mockResolvedValueOnce(true);
    await tauriResolver.invalidate!(results[0]);
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("player_invalidate", { source: "youtube", sourceId: "1uYWYWPc9HU" });
  });
});
