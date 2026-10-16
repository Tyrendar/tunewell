// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));

const { arrangeRows } = await import("./PlaylistTools");
const { mergeSimilar, pickSeeds } = await import("./PlaylistRecommendations");
import type { LibraryTrack } from "../../library/types";
import type { SourceTrack } from "../../sources";

const track = (id: string, title: string, artist: string, playCount = 0, lastPlayedAt: number | null = null): LibraryTrack => ({
  id: 0, source: "youtube", sourceId: id, title, artistId: null, artistName: artist, albumId: null, albumTitle: null,
  durationMs: 1000, artworkUrl: null, thumbnailUrl: null, sourceUrl: null, createdAt: 0, lastPlayedAt, playCount, libraryAddedAt: null,
});
const rows = [
  track("a", "Karma Police", "Radiohead", 3, 100),
  track("b", "Glory Box", "Portishead", 9, 50),
  track("c", "Airbag", "Radiohead", 0, null),
  track("d", "Roads", "Portishead", 3, 300),
].map((t) => ({ key: t.sourceId, track: t, item: null }));
const ids = (r: { key: string }[]) => r.map((x) => x.key);
const none = new Set<string>();

describe("arrangeRows", () => {
  it("custom order is the playlist's own", () => {
    expect(ids(arrangeRows(rows, "", "custom", none))).toEqual(["a", "b", "c", "d"]);
  });

  it("search matches every word in title, artist or album, ignoring case", () => {
    expect(ids(arrangeRows(rows, "radiohead", "custom", none))).toEqual(["a", "c"]);
    expect(ids(arrangeRows(rows, "  ROADS portis ", "custom", none))).toEqual(["d"]);
    expect(ids(arrangeRows(rows, "nothing like it", "custom", none))).toEqual([]);
  });

  it("most listened first; ties go to the more recently played", () => {
    expect(ids(arrangeRows(rows, "", "most_played", none))).toEqual(["b", "d", "a", "c"]);
  });

  it("recently played and title", () => {
    expect(ids(arrangeRows(rows, "", "recently_played", none))).toEqual(["d", "a", "b", "c"]);
    expect(ids(arrangeRows(rows, "", "title", none))).toEqual(["c", "b", "a", "d"]);
  });

  it("downloaded (or not) first, keeping the playlist's order within each group", () => {
    const downloaded = new Set(["youtube-c", "youtube-a"]);
    expect(ids(arrangeRows(rows, "", "downloaded", downloaded))).toEqual(["a", "c", "b", "d"]);
    expect(ids(arrangeRows(rows, "", "not_downloaded", downloaded))).toEqual(["b", "d", "a", "c"]);
  });

  it("sorts and searches together", () => {
    expect(ids(arrangeRows(rows, "portishead", "most_played", none))).toEqual(["b", "d"]);
  });
});

const song = (id: string, playCount = 0): SourceTrack & { playCount: number } => ({
  source: "youtube", sourceId: id, title: id, artist: null, album: null, durationMs: null, artworkUrl: null, sourceUrl: null, playCount,
});

describe("recommendations", () => {
  it("seeds with the most played songs plus others from across the playlist", () => {
    const list = Array.from({ length: 20 }, (_, i) => song(`s${i}`, i === 7 ? 50 : i === 12 ? 40 : i === 3 ? 30 : 0));
    const seeds = pickSeeds(list, 0).map((s) => s.sourceId);
    expect(seeds).toHaveLength(5);
    expect(seeds.slice(0, 3)).toEqual(["s7", "s12", "s3"]);
    expect(new Set(seeds).size).toBe(5);
    expect(pickSeeds(list, 1).map((s) => s.sourceId)).not.toEqual(seeds);
    expect(pickSeeds([song("only")], 0).map((s) => s.sourceId)).toEqual(["only"]);
  });

  it("takes turns between seeds, without duplicates or songs already in the playlist", () => {
    const merged = mergeSimilar(
      [[song("x1"), song("in"), song("x2")], [song("y1"), song("x1"), song("y2")]],
      new Set(["youtube:in"]),
      4,
    );
    expect(merged.map((s) => s.sourceId)).toEqual(["x1", "y1", "x2", "y2"]);
  });
});
