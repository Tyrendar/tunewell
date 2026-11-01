import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../../library/types";
import { buildProfile, type TrackSignals } from "../../recommendations/profile";
import type { SourceTrack } from "../../sources";
import type { QueueItem } from "../queue";
import { classicOrder, seededRandom, shufflerFor } from "./engine";
import { DEFAULT_WEIGHTS } from "./settings";
import { smartOrder, type SmartContext } from "./smart";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const song = (id: string, artist: string | null = `artist-${id}`, album: string | null = null): SourceTrack => ({
  source: "t", sourceId: id, title: id, artist, album, durationMs: 1000, artworkUrl: null, sourceUrl: null,
});
const items = (songs: SourceTrack[]): QueueItem[] => songs.map((track, i) => ({ uid: `u${i}`, track }));
const ids = (list: QueueItem[]) => list.map((i) => i.track.sourceId);

function signals(track: SourceTrack, s: Partial<TrackSignals> & { lastPlayedAt?: number } = {}): TrackSignals {
  const lib: LibraryTrack = {
    id: 0, source: track.source, sourceId: track.sourceId, title: track.title, artistId: null, artistName: track.artist,
    albumId: null, albumTitle: track.album, durationMs: 1000, artworkUrl: null, thumbnailUrl: null, sourceUrl: null,
    createdAt: 0, lastPlayedAt: s.lastPlayedAt ?? null, playCount: s.totalPlays ?? 0, libraryAddedAt: 0,
  };
  return {
    track: lib, plays: 0, totalPlays: 0, completedPlays: 0, avgCompletion: null, recentPlays: 0, skips: 0,
    lastSkippedAt: null, favorite: false, playlistAdds: 0, importedAdds: 0, ...s,
  };
}

function context(over: Partial<SmartContext> = {}, all: TrackSignals[] = []): SmartContext {
  return {
    now: NOW, profile: buildProfile(all), lastHeard: () => undefined, recent: [], artistSeparation: 4,
    avoidRepeatsDays: 7, weights: DEFAULT_WEIGHTS, ...over,
  };
}

/** Average position of the songs matching `which`, over many seeds. */
function averagePosition(list: QueueItem[], ctx: SmartContext, which: (id: string) => boolean, runs = 400) {
  let sum = 0;
  let n = 0;
  for (let seed = 1; seed <= runs; seed++) {
    smartOrder(list, [], seededRandom(seed), ctx).forEach((it, pos) => {
      if (which(it.track.sourceId)) (sum += pos), n++;
    });
  }
  return sum / n;
}

describe("Smart Shuffle", () => {
  it("has every song exactly once in a round; a song listed twice plays again only at the end", () => {
    const list = items([...Array.from({ length: 40 }, (_, i) => song(`s${i}`, `a${i % 7}`)), song("s3", "a3")]);
    for (let seed = 1; seed <= 30; seed++) {
      const order = ids(smartOrder(list, [], seededRandom(seed), context()));
      expect(order).toHaveLength(41);
      expect(new Set(order.slice(0, 40)).size).toBe(40);
      expect(order[40]).toBe("s3");
    }
  });

  it("handles empty, single and two-song lists", () => {
    expect(smartOrder([], [], seededRandom(1), context())).toEqual([]);
    expect(ids(smartOrder(items([song("a")]), [], seededRandom(1), context()))).toEqual(["a"]);
    expect(ids(smartOrder(items([song("a"), song("b")]), [], seededRandom(1), context())).sort()).toEqual(["a", "b"]);
  });

  it("is reproducible: the same seed and signals give the same order", () => {
    const list = items(Array.from({ length: 30 }, (_, i) => song(`s${i}`, `a${i % 6}`)));
    const once = ids(shufflerFor({ mode: "smart", seed: 5, cycle: 0 }, context())(list, []));
    expect(ids(shufflerFor({ mode: "smart", seed: 5, cycle: 0 }, context())(list, []))).toEqual(once);
    expect(ids(shufflerFor({ mode: "smart", seed: 5, cycle: 1 }, context())(list, []))).not.toEqual(once);
  });

  it("without your taste and history (no context) it orders like Classic", () => {
    const list = items(Array.from({ length: 10 }, (_, i) => song(`s${i}`)));
    expect(ids(shufflerFor({ mode: "smart", seed: 9, cycle: 0 })(list, []))).toEqual(ids(classicOrder(list, [], seededRandom(9))));
  });

  it("keeps the chosen number of songs between two by the same artist when the list allows it", () => {
    // 12 artists, 3 songs each: room enough for 4 songs between them.
    const list = items(Array.from({ length: 36 }, (_, i) => song(`s${i}`, `a${i % 12}`)));
    let violations = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const order = smartOrder(list, [], seededRandom(seed), context({ artistSeparation: 4 }));
      order.forEach((it, pos) => {
        const near = order.slice(Math.max(0, pos - 4), pos).map((o) => o.track.artist);
        if (near.includes(it.track.artist)) violations++;
      });
    }
    // Only at the very end can it run out of other artists; that's rare.
    expect(violations / (100 * 36)).toBeLessThan(0.01);
  });

  it("spaces artists from the song playing now and what played before it", () => {
    const list = items(Array.from({ length: 20 }, (_, i) => song(`s${i}`, `a${i % 5}`)));
    const before = items([song("now", "a0")]);
    for (let seed = 1; seed <= 50; seed++) {
      const order = smartOrder(list, before, seededRandom(seed), context({ artistSeparation: 3 }));
      expect(order.slice(0, 3).map((i) => i.track.artist)).not.toContain("a0");
    }
  });

  it("a single artist (or too few) still gets every song, nothing left out", () => {
    const list = items(Array.from({ length: 8 }, (_, i) => song(`s${i}`, "solo")));
    expect(new Set(ids(smartOrder(list, [], seededRandom(3), context({ artistSeparation: 6 })))).size).toBe(8);
  });

  it("songs heard recently come later (on average), not never", () => {
    const songs = Array.from({ length: 20 }, (_, i) => song(`s${i}`));
    const heard = new Set(songs.slice(0, 10).map((s) => s.sourceId));
    const ctx = context({ lastHeard: (t) => (heard.has(t.sourceId) ? NOW - DAY / 2 : undefined) });
    const list = items(songs);
    expect(averagePosition(list, ctx, (id) => heard.has(id))).toBeGreaterThan(averagePosition(list, ctx, (id) => !heard.has(id)) + 2);
    const firsts = new Set(Array.from({ length: 400 }, (_, s) => ids(smartOrder(list, [], seededRandom(s + 1), ctx))[0]));
    expect([...firsts].some((id) => heard.has(id))).toBe(true);
  });

  it("heard longer ago than the window: no longer held back", () => {
    const songs = Array.from({ length: 20 }, (_, i) => song(`s${i}`));
    const old = new Set(songs.slice(0, 10).map((s) => s.sourceId));
    const ctx = context({ avoidRepeatsDays: 1, lastHeard: (t) => (old.has(t.sourceId) ? NOW - 3 * DAY : undefined) });
    const diff = averagePosition(items(songs), ctx, (id) => old.has(id)) - averagePosition(items(songs), ctx, (id) => !old.has(id));
    expect(Math.abs(diff)).toBeLessThan(1);
  });

  it("favourites (and artists you like) lean the order, but don't take it over", () => {
    const songs = Array.from({ length: 50 }, (_, i) => song(`s${i}`));
    const favs = songs.slice(0, 5);
    const ctx = context({}, favs.map((t) => signals(t, { favorite: true, totalPlays: 10, plays: 10 })));
    const list = items(songs);
    const isFav = (id: string) => favs.some((f) => f.sourceId === id);
    expect(averagePosition(list, ctx, isFav)).toBeLessThan(averagePosition(list, ctx, (id) => !isFav(id)) - 5);
    let favFirst = 0;
    for (let seed = 1; seed <= 1000; seed++) if (isFav(ids(smartOrder(list, [], seededRandom(seed), ctx))[0])) favFirst++;
    // Uniform would be 10%; leaning, but most first songs are still others.
    expect(favFirst / 1000).toBeGreaterThan(0.12);
    expect(favFirst / 1000).toBeLessThan(0.5);
  });

  it("one skip lowers a song's chances a little; it still plays, and old skips fade", () => {
    const songs = Array.from({ length: 10 }, (_, i) => song(`s${i}`));
    const fresh = context({}, [signals(songs[0], { skips: 1, lastSkippedAt: NOW })]);
    const faded = context({}, [signals(songs[0], { skips: 1, lastSkippedAt: NOW - 365 * DAY })]);
    const list = items(songs);
    const skipped = (id: string) => id === "s0";
    const recent = averagePosition(list, fresh, skipped, 2000);
    expect(recent).toBeGreaterThan(4.5);
    expect(averagePosition(list, faded, skipped, 2000)).toBeLessThan(recent);
    const firsts = Array.from({ length: 400 }, (_, s) => ids(smartOrder(list, [], seededRandom(s + 1), fresh))[0]);
    expect(firsts).toContain("s0");
  });

  it("songs from the same album aren't put back to back while others remain", () => {
    const songs = Array.from({ length: 12 }, (_, i) => song(`s${i}`, "one artist", i < 6 ? "First" : "Second"));
    let together = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const order = smartOrder(items(songs), [], seededRandom(seed), context({ artistSeparation: 0 }));
      for (let i = 1; i < order.length; i++) if (order[i].track.album === order[i - 1].track.album) together++;
    }
    // A random order puts about 5 of 11 pairs together; the album spacing well under that.
    expect(together / (200 * 11)).toBeLessThan(0.35);
  });

  it("artists heard a lot this session wait their turn", () => {
    const songs = Array.from({ length: 24 }, (_, i) => song(`s${i}`, `a${i % 4}`));
    const recent = items(Array.from({ length: 8 }, (_, i) => song(`h${i}`, "a0")));
    const ctx = context({ recent, artistSeparation: 0 });
    const list = items(songs);
    const a0 = (id: string) => Number(id.slice(1)) % 4 === 0;
    expect(averagePosition(list, ctx, a0)).toBeGreaterThan(averagePosition(list, ctx, (id) => !a0(id)) + 1);
  });

  it("orders a large library quickly", () => {
    const list = items(Array.from({ length: 5000 }, (_, i) => song(`s${i}`, `a${i % 800}`, `al${i % 1500}`)));
    const started = performance.now();
    expect(smartOrder(list, [], seededRandom(1), context())).toHaveLength(5000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
