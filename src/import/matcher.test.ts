import { describe, expect, it } from "vitest";
import type { SourceTrack } from "../sources";
import { normalize, parseTitle, rankCandidates, scoreCandidate, searchQuery, similarity } from "./matcher";
import type { ImportedTrack } from "./types";

const song = (title: string, artists: string[], durationMs: number | null = 263_000): ImportedTrack => ({
  originId: "sp", title, artists, album: null, durationMs,
});
const yt = (title: string, artist: string | null, durationMs: number | null = 263_000, id = title): SourceTrack => ({
  source: "youtube", sourceId: id, title, artist, album: null, durationMs, artworkUrl: null, sourceUrl: null,
});

describe("reading titles", () => {
  it("normalizes case, accents, punctuation and ampersands", () => {
    expect(normalize("Beyoncé & JAY-Z: Déjà Vu!")).toBe("beyonce and jay z deja vu");
    expect(normalize("گل گندم")).toBe("گل گندم");
  });
  it("separates the base title from versions and featured artists", () => {
    const t = parseTitle("Get Lucky (feat. Pharrell Williams & Nile Rodgers) - Radio Edit");
    expect(t.base).toBe("get lucky");
    expect([...t.versions]).toEqual(["edit"]);
    expect(t.featured).toEqual(["Pharrell Williams", "Nile Rodgers"]);
    expect([...parseTitle("Karma Police - Remastered 2011").versions]).toEqual(["remaster"]);
    expect([...parseTitle("Creep (Acoustic) [Live at KROQ]").versions].sort()).toEqual(["acoustic", "live"]);
    expect(parseTitle("Mr. Brightside").base).toBe("mr brightside"); // no version: nothing removed
  });
  it("similarity tolerates small typos and word order", () => {
    expect(similarity("karma police", "karma police")).toBe(1);
    expect(similarity("karma police", "karma polic")).toBeGreaterThan(0.85);
    expect(similarity("police karma", "karma police")).toBe(1);
    expect(similarity("karma police", "no surprises")).toBeLessThan(0.3);
  });
});

describe("matching", () => {
  it("the same song on YouTube Music is a confident match, even with remaster/edit labels", () => {
    const r = rankCandidates(song("Karma Police - Remastered 2011", ["Radiohead"], 263_986), [
      yt("Karma Police", "Radiohead", 262_000),
      yt("No Surprises", "Radiohead"),
    ]);
    expect(r.status).toBe("matched");
    expect(r.ranked[0].track.title).toBe("Karma Police");
  });

  it("a live or karaoke version never quietly replaces the studio song", () => {
    const studio = song("Creep", ["Radiohead"], 238_000);
    const r = rankCandidates(studio, [yt("Creep (Live)", "Radiohead", 250_000), yt("Creep (Karaoke Version)", "Karaoke Hits", 238_000)]);
    expect(r.status).not.toBe("matched");
    expect(scoreCandidate(studio, yt("Creep (Live)", "Radiohead", 250_000)).version).toBe(0);
  });

  it("the right version wins when the playlist asks for it", () => {
    const r = rankCandidates(song("Creep - Acoustic", ["Radiohead"], 230_000), [
      yt("Creep", "Radiohead", 238_000, "studio"),
      yt("Creep (Acoustic)", "Radiohead", 230_000, "acoustic"),
    ]);
    expect(r.ranked[0].track.sourceId).toBe("acoustic");
    expect(r.status).toBe("matched");
  });

  it("same title by another artist is not a match", () => {
    const r = rankCandidates(song("Creep", ["Radiohead"]), [yt("Creep", "TLC", 269_000)]);
    expect(r.status).not.toBe("matched");
  });

  it("collaborations match on any listed artist, featured artists included", () => {
    expect(rankCandidates(song("One More Time", ["Daft Punk"], 320_000), [yt("One More Time", "Daft Punk", 320_000)]).status).toBe("matched");
    const feat = rankCandidates(song("Get Lucky (feat. Pharrell Williams)", ["Daft Punk"], 248_000), [
      yt("Get Lucky", "Daft Punk, Pharrell Williams & Nile Rodgers", 248_000),
    ]);
    expect(feat.status).toBe("matched");
  });

  it("an 'Artist - Title' upload still finds the artist", () => {
    const s = scoreCandidate(song("Lucky", ["Radiohead"]), yt("Radiohead - Lucky", null));
    expect(s.artist).toBe(0.8);
  });

  it("a very different length makes it uncertain rather than matched", () => {
    const r = rankCandidates(song("Paranoid Android", ["Radiohead"], 387_000), [yt("Paranoid Android", "Radiohead", 200_000)]);
    expect(r.status).toBe("uncertain");
  });

  it("nothing useful found", () => {
    expect(rankCandidates(song("Karma Police", ["Radiohead"]), []).status).toBe("notFound");
    expect(rankCandidates(song("Karma Police", ["Radiohead"]), [yt("Totally Different", "Someone", 30_000)]).status).toBe("notFound");
  });

  it("search asks for the base title and artist, keeping versions that matter", () => {
    expect(searchQuery(song("Karma Police - Remastered 2011", ["Radiohead"]))).toBe("karma police radiohead");
    expect(searchQuery(song("Creep (Acoustic)", ["Radiohead"]))).toBe("creep radiohead acoustic");
    expect(searchQuery(song("Get Lucky (feat. Pharrell Williams)", ["Daft Punk", "Pharrell Williams"]))).toBe("get lucky daft punk");
  });
});
