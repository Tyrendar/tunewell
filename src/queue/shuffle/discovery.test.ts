import { describe, expect, it } from "vitest";
import { buildProfile } from "../../recommendations/profile";
import type { SourceTrack } from "../../sources";
import { current, setShuffle, upcoming, type QueueItem } from "../queue";
import { QueueController, type QueuePlayer } from "../QueueController";
import { parseSaved } from "../persistence";
import { discoveryOrder, EVERY } from "./discovery";
import { seededRandom, shufflerFor } from "./engine";
import { DEFAULT_WEIGHTS, type DiscoveryLevel } from "./settings";
import type { SmartContext } from "./smart";

const song = (id: string, artist = `artist-${id}`): SourceTrack => ({
  source: "t", sourceId: id, title: id, artist, album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null,
});
const items = (songs: SourceTrack[]): QueueItem[] => songs.map((track, i) => ({ uid: `u${i}`, track }));
const mine = (n: number) => items(Array.from({ length: n }, (_, i) => song(`m${i}`, `a${i % 10}`)));
const recs = (n: number) => Array.from({ length: n }, (_, i) => song(`r${i}`, `r-artist${i}`));

function context(over: Partial<SmartContext> = {}, suggestions = recs(40)): SmartContext {
  return {
    now: 0, profile: null, lastHeard: () => undefined, recent: [], artistSeparation: 3, avoidRepeatsDays: 7,
    weights: DEFAULT_WEIGHTS, suggestions: () => suggestions, discovery: "medium", ...over,
  };
}
const order = (list: QueueItem[], ctx: SmartContext, seed = 1) => discoveryOrder(list, [], seededRandom(seed), ctx, "sg");

describe("Discovery shuffle", () => {
  it("keeps every one of your songs, once, and mixes suggestions in, marked", () => {
    const list = mine(40);
    const out = order(list, context());
    const yours = out.filter((i) => !i.suggested);
    expect(new Set(yours.map((i) => i.uid))).toEqual(new Set(list.map((i) => i.uid)));
    const suggested = out.filter((i) => i.suggested);
    expect(suggested.length).toBeGreaterThan(0);
    expect(suggested.every((i) => i.track.sourceId.startsWith("r"))).toBe(true);
    expect(new Set(out.map((i) => i.uid)).size).toBe(out.length);
  });

  it("the level sets how many: a few, some, plenty", () => {
    const count = (discovery: DiscoveryLevel) => order(mine(60), context({ discovery })).filter((i) => i.suggested).length;
    const [low, medium, high] = [count("low"), count("medium"), count("high")];
    expect(low).toBeLessThan(medium);
    expect(medium).toBeLessThan(high);
    // About one in EVERY songs.
    expect(Math.abs(medium / (60 + medium) - 1 / EVERY.medium)).toBeLessThan(0.06);
  });

  it("never starts with a suggestion, never puts two in a row", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const out = order(mine(30), context({ discovery: "high" }), seed);
      expect(out[0].suggested).toBeFalsy();
      for (let i = 1; i < out.length; i++) expect(out[i].suggested && out[i - 1].suggested).toBeFalsy();
    }
  });

  it("never suggests a song in the list, one you said not to suggest, or one you keep skipping", () => {
    const list = items([...Array.from({ length: 20 }, (_, i) => song(`m${i}`)), song("r0", "r-artist0")]);
    const skipped = recs(5)[2];
    const profile = buildProfile([
      {
        track: { id: 1, source: "t", sourceId: skipped.sourceId, title: "", artistId: null, artistName: skipped.artist, albumId: null,
          albumTitle: null, durationMs: 1, artworkUrl: null, thumbnailUrl: null, sourceUrl: null, createdAt: 0, lastPlayedAt: null,
          playCount: 0, libraryAddedAt: null },
        plays: 0, totalPlays: 0, completedPlays: 0, avgCompletion: null, recentPlays: 0, skips: 3, lastSkippedAt: 0,
        favorite: false, playlistAdds: 0, importedAdds: 0,
      },
    ]);
    const ctx = context({ profile, discovery: "high", excluded: (t) => t.sourceId === "r1" }, recs(5));
    for (let seed = 1; seed <= 20; seed++) {
      const ids = order(list, ctx, seed).filter((i) => i.suggested).map((i) => i.track.sourceId);
      expect(ids).not.toContain("r0");
      expect(ids).not.toContain("r1");
      expect(ids).not.toContain("r2");
    }
  });

  it("with nothing to suggest (or a tiny list) it's just Smart", () => {
    expect(order(mine(20), context({}, [])).some((i) => i.suggested)).toBe(false);
    expect(order(mine(1), context()).some((i) => i.suggested)).toBe(false);
    expect(order([], context())).toEqual([]);
  });

  it("is reproducible from its seed; a new round brings new suggestions instead of the old ones", () => {
    const list = mine(30);
    const state = { mode: "discovery" as const, seed: 7, cycle: 0 };
    const first = shufflerFor(state, context())(list, []);
    expect(shufflerFor(state, context())(list, []).map((i) => i.track.sourceId)).toEqual(first.map((i) => i.track.sourceId));
    const next = shufflerFor({ ...state, cycle: 1 }, context())(first, []);
    const nextIds = new Set(next.map((i) => i.uid));
    expect(first.filter((i) => i.suggested).some((i) => nextIds.has(i.uid))).toBe(false);
    expect(next.filter((i) => !i.suggested)).toHaveLength(30);
  });
});

describe("suggestions in the queue", () => {
  class FakePlayer implements QueuePlayer {
    async load() {}
    async play() {}
    async seek() {}
    getState() {
      return { positionSec: 0, status: "playing" as const };
    }
    onEnded() {
      return () => {};
    }
  }
  const controller = () =>
    new QueueController(new FakePlayer(), seededRandom(3), undefined, { mode: () => "discovery", context: (recent) => context({ recent }) });

  it("turning shuffle off takes the upcoming suggestions out; the list is as it was", () => {
    const q = controller();
    const list = mine(20).map((i) => i.track);
    q.playAll(list, { shuffle: true });
    expect(upcoming(q.getState()).some((i) => i.suggested)).toBe(true);
    q.setShuffle(false);
    const s = q.getState();
    expect(s.items.some((i) => i.suggested && s.items.indexOf(i) > s.index)).toBe(false);
    const playing = current(s)!.track.sourceId;
    expect(upcoming(s).map((i) => i.track.sourceId)).toEqual(list.map((t) => t.sourceId).filter((id) => id !== playing));
  });

  it("suggestions stay marked through a restart", () => {
    const q = controller();
    q.playAll(mine(20).map((i) => i.track), { shuffle: true });
    const marked = q.getState().items.filter((i) => i.suggested).map((i) => i.track.sourceId);
    const saved = parseSaved(JSON.parse(JSON.stringify({ version: 1, queue: q.snapshot(), positionSec: 0 })));
    const again = controller();
    again.restore(saved!.queue);
    expect(again.getState().items.filter((i) => i.suggested).map((i) => i.track.sourceId)).toEqual(marked);
  });

  it("desktop shuffle is untouched: turning shuffle off with no suggestions works as before", () => {
    const s = { items: mine(4), index: 0, shuffle: true, repeat: "off" as const, unshuffledOrder: ["u0", "u1", "u2", "u3"] };
    expect(setShuffle({ ...s, items: [s.items[0], s.items[2], s.items[3], s.items[1]] }, false).items.map((i) => i.uid)).toEqual(["u0", "u1", "u2", "u3"]);
  });
});
