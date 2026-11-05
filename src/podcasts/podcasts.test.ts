import { describe, expect, it, vi } from "vitest";
import type { PlaylistPreview, SourceTrack } from "../sources/types";
import { chapterAt, createChapters } from "./chapters";
import { connectEpisodes, createEpisodes, isEpisode } from "./episodes";
import { createShowSpeeds } from "./showSpeed";
import { createShows, newEpisodes } from "./shows";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const ep = (id: string, minutes = 60, album = "History Hour"): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist: "BBC", album, durationMs: minutes * 60_000, artworkUrl: null, sourceUrl: null,
});
const song = (id: string) => ep(id, 3, "Some Album");

describe("episodes", () => {
  const store = () => createEpisodes({ loadSaved: async () => ({}), save: async () => {}, now: () => 1 });

  it("are long; a song isn't one", () => {
    expect(isEpisode(ep("a"))).toBe(true);
    expect(isEpisode(song("s"))).toBe(false);
  });

  it("carry on a little before where you stopped; played ones and barely started ones start over", () => {
    const s = store();
    s.update(ep("a"), 600, 3600);
    expect(s.resumeAt(ep("a"))).toBe(595);
    expect(s.label(ep("a"))).toBe("50 min left");
    s.update(ep("b"), 10, 3600);
    expect(s.resumeAt(ep("b"))).toBe(0);
    s.update(ep("c"), 3570, 3600);
    expect(s.get(ep("c"))?.done).toBe(true);
    expect(s.resumeAt(ep("c"))).toBe(0);
    expect(s.label(ep("c"))).toBe("Played");
    s.update(song("s"), 100, 180);
    expect(s.get(song("s"))).toBeNull();
  });

  it("can be marked played or not by hand", () => {
    const s = store();
    s.update(ep("a"), 600, 3600);
    s.mark(ep("a"), true);
    expect(s.label(ep("a"))).toBe("Played");
    s.mark(ep("a"), false);
    expect(s.label(ep("a"))).toBeNull();
    expect(s.resumeAt(ep("a"))).toBe(0);
  });

  it("are noted as they play and when left, and start where you stopped", () => {
    const s = store();
    let state = { track: ep("a") as SourceTrack | null, positionSec: 0, durationSec: 3600, status: "playing", playId: 1 };
    const listeners = new Set<() => void>();
    const player = { getState: () => state, subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)), startAt: null as ((t: SourceTrack) => number) | null };
    connectEpisodes(player, s);
    const tick = (patch: Partial<typeof state>) => {
      state = { ...state, ...patch };
      listeners.forEach((l) => l());
    };
    tick({ positionSec: 5 });
    tick({ positionSec: 300 });
    expect(s.get(ep("a"))?.pos).toBe(300);
    tick({ positionSec: 305 });
    expect(s.get(ep("a"))?.pos).toBe(300); // not every tick
    tick({ positionSec: 312, status: "ready" }); // paused
    expect(s.get(ep("a"))?.pos).toBe(312);
    tick({ track: song("s"), playId: 2, positionSec: 0, durationSec: 180, status: "loading" });
    expect(player.startAt!(ep("a"))).toBe(307);
  });
});

describe("your shows", () => {
  const page = (ids: string[]): PlaylistPreview => ({
    id: "MPSPPLx", title: "History Hour", author: "BBC", description: null, artworkUrl: null, trackCount: null, truncated: false, tracks: ids.map((i) => ep(i)),
  });

  it("list episodes that came out after saving, until played", async () => {
    let current = page(["e2", "e1"]);
    const s = createShows({ loadSaved: async () => null, save: async () => {}, fetch: async () => current, now: () => 1 });
    await s.save({ ...current, id: "MPSPPLx" });
    expect(await s.check()).toBe(0);
    current = page(["e4", "e3", "e2", "e1"]);
    expect(await s.check()).toBe(2);
    expect(newEpisodes(s.getState(), () => false).map((t) => t.sourceId)).toEqual(["e4", "e3"]);
    expect(newEpisodes(s.getState(), (t) => t.sourceId === "e4").map((t) => t.sourceId)).toEqual(["e3"]);
    await s.remove("MPSPPLx");
    expect(s.getState().shows).toEqual([]);
  });

  it("are checked when due", async () => {
    let at = 0;
    const fetch = vi.fn(async () => page(["e1"]));
    const s = createShows({ loadSaved: async () => ({ shows: [], checkedAt: 0 }), save: async () => {}, fetch, now: () => at });
    await s.save({ ...page(["e1"]), id: "MPSPPLx" });
    at = 7 * 60 * 60 * 1000;
    await s.checkIfDue();
    await s.checkIfDue();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("chapters", () => {
  const list = [{ startSec: 0, title: "Intro" }, { startSec: 39, title: "Case one" }, { startSec: 1995, title: "Case two" }];

  it("the one playing", () => {
    expect(chapterAt(list, 0)).toBe(0);
    expect(chapterAt(list, 40)).toBe(1);
    expect(chapterAt(list, 5000)).toBe(2);
    expect(chapterAt([{ startSec: 10, title: "Late" }], 2)).toBe(-1);
  });

  it("are kept once found; a song played from the cache (unknown) is asked about next time", async () => {
    const lookup = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(list);
    const c = createChapters({ loadSaved: async () => ({}), save: async () => {}, lookup });
    await c.find(ep("a"));
    expect(c.get(ep("a"))).toEqual([]);
    await c.find(ep("a"));
    await c.find(ep("a"));
    expect(c.get(ep("a"))).toEqual(list);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

describe("speed per show", () => {
  it("episodes play at their show's speed (1× until chosen); songs at Sound effects' speed", async () => {
    const applied: (number | null)[] = [];
    const s = createShowSpeeds({ loadSaved: async () => ({ "history hour": 1.5 }), save: async () => {}, apply: (v) => void applied.push(v) });
    await s.load();
    s.playing(ep("a"));
    expect(applied.at(-1)).toBe(1.5);
    s.playing(ep("b", 60, "Another Show"));
    expect(applied.at(-1)).toBe(1);
    s.set(ep("b", 60, "Another Show"), 1.25);
    expect(applied.at(-1)).toBe(1.25);
    s.playing(song("s"));
    expect(applied.at(-1)).toBeNull();
    s.playing(ep("c", 60, "Another Show"));
    expect(applied.at(-1)).toBe(1.25);
  });
});
