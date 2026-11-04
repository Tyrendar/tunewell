import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources/types";
import { artistMix, mixName, type PickedArtist } from "./artistMix";

const song = (artist: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: `${artist}-${title}`, title, artist, album: null, durationMs: null, artworkUrl: null, sourceUrl: null,
});
const songs = (artist: string, n: number) => Array.from({ length: n }, (_, i) => song(artist, `s${i}`));
const similar = (n: number, each: number, prefix = "Like") => Array.from({ length: n }, (_, i) => songs(`${prefix} ${i}`, each)).flat();

const portishead: PickedArtist = { name: "Portishead", songs: songs("Portishead", 40), like: [...similar(20, 4), ...songs("Massive Attack", 2)] };
const massive: PickedArtist = { name: "Massive Attack", songs: songs("Massive Attack", 30), like: similar(20, 4, "Near") };
const count = (tracks: SourceTrack[], artist: string) => tracks.filter((t) => t.artist === artist).length;

describe("a playlist from artists you pick", () => {
  it("has the length asked for, the picked artists' share as chosen, the rest by similar artists", () => {
    const focus = artistMix([portishead], 50, "focus", () => false, 1);
    expect(focus).toHaveLength(50);
    expect(count(focus, "Portishead")).toBe(35);
    const discover = artistMix([portishead], 50, "discover", () => false, 1);
    expect(count(discover, "Portishead")).toBe(13);
    expect(discover.filter((t) => t.artist?.startsWith("Like ")).length).toBe(37);
  });

  it("takes each picked artist in turn; a similar artist at most three times; a picked one never counts as similar", () => {
    const mix = artistMix([portishead, massive], 50, "balanced", () => false, 2);
    expect(Math.abs(count(mix, "Portishead") - count(mix, "Massive Attack"))).toBeLessThanOrEqual(1);
    const bySimilar = new Map<string, number>();
    for (const t of mix) if (!["Portishead", "Massive Attack"].includes(t.artist!)) bySimilar.set(t.artist!, (bySimilar.get(t.artist!) ?? 0) + 1);
    expect(Math.max(...bySimilar.values())).toBeLessThanOrEqual(3);
  });

  it("makes up the length with the picked artists' songs when similar ones run short, and never repeats or puts one artist twice in a row", () => {
    const few: PickedArtist = { name: "Portishead", songs: songs("Portishead", 30), like: songs("Tricky", 2) };
    const mix = artistMix([few, { ...massive, like: [] }], 40, "discover", () => false, 3);
    expect(mix.filter((t) => t.artist === "Tricky")).toHaveLength(2);
    expect(mix).toHaveLength(40);
    expect(new Set(mix.map((t) => t.sourceId)).size).toBe(40);
    expect(mix.filter((t, i) => i > 0 && t.artist === mix[i - 1].artist).length).toBeLessThanOrEqual(1);
  });

  it("leaves out songs you don't want, and varies with the seed", () => {
    const mix = artistMix([portishead], 25, "balanced", (t) => t.title === "s0", 4);
    expect(mix.some((t) => t.title === "s0")).toBe(false);
    expect(artistMix([portishead], 25, "balanced", () => false, 5).map((t) => t.sourceId)).not.toEqual(artistMix([portishead], 25, "balanced", () => false, 6).map((t) => t.sourceId));
  });

  it("only the picked artists' songs when asked: none by similar artists, as many as they have", () => {
    const mix = artistMix([portishead, massive], 50, "discover", () => false, 7, true);
    expect(mix).toHaveLength(50);
    expect(mix.every((t) => t.artist === "Portishead" || t.artist === "Massive Attack")).toBe(true);
    const short = artistMix([{ ...portishead, songs: songs("Portishead", 12) }], 25, "balanced", () => false, 8, true);
    expect(short).toHaveLength(12);
  });

  it("is named after the artists", () => {
    expect(mixName(["Portishead"])).toBe("Portishead Mix");
    expect(mixName(["Portishead", "Tricky"])).toBe("Portishead & Tricky Mix");
    expect(mixName(["A", "B", "C"])).toBe("A, B & more Mix");
  });
});
