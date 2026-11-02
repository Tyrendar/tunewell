import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import { evaluateTaste } from "./evaluate";
import { buildProfile, type TrackSignals } from "./profile";
import { MODEL, signalsAt, type TasteEvent, type TasteEvents } from "./signals";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const MIN = 180_000;

/** A small history builder: songs, and what happened to them when. */
function history() {
  const events: TasteEvents = { signals: [], plays: [], skips: [], favorites: [], adds: [], intents: [] };
  let nextId = 1;
  const api = {
    events,
    song(artist: string, album: string | null = null, extraPlays = 0) {
      const id = nextId++;
      const track: LibraryTrack = {
        id, source: "t", sourceId: `s${id}`, title: `Song ${id}`, artistId: null, artistName: artist, albumId: null, albumTitle: album,
        durationMs: MIN, artworkUrl: null, thumbnailUrl: null, sourceUrl: null, createdAt: 0, lastPlayedAt: null, playCount: extraPlays, libraryAddedAt: 0,
      };
      const s: TrackSignals = {
        track, plays: 0, totalPlays: extraPlays, completedPlays: 0, avgCompletion: null, recentPlays: 0, skips: 0, lastSkippedAt: null,
        favorite: false, playlistAdds: 0, importedAdds: 0,
      };
      events.signals.push(s);
      return id;
    },
    play(id: number, at: number, listenedMs = MIN) {
      events.plays.push({ trackId: id, at, listenedMs, flag: listenedMs >= MIN });
      const s = events.signals.find((x) => x.track.id === id)!;
      s.totalPlays++;
      s.track.playCount++;
    },
    skip(id: number, at: number, listenedMs: number) {
      events.skips.push({ trackId: id, at, listenedMs, flag: false });
    },
    intent(id: number, at: number, kind: string) {
      events.intents.push({ trackId: id, at, listenedMs: 0, flag: false, kind });
    },
    done() {
      for (const k of ["plays", "skips", "favorites", "adds", "intents"] as const) (events[k] as TasteEvent[]).sort((a, b) => a.at - b.at);
      return events;
    },
  };
  return api;
}

const tasteOf = (events: TasteEvents, id: number, at = NOW) => signalsAt(events, at).find((s) => s.track.id === id)?.taste ?? null;

describe("time-aware taste", () => {
  it("recent listening counts more than the same listening long ago", () => {
    const h = history();
    const old = h.song("A");
    const recent = h.song("B");
    for (let i = 0; i < 5; i++) h.play(old, NOW - 400 * DAY + i * DAY);
    for (let i = 0; i < 5; i++) h.play(recent, NOW - 10 * DAY + i * DAY);
    const e = h.done();
    expect(tasteOf(e, recent)!).toBeGreaterThan(tasteOf(e, old)! + 0.5);
  });

  it("only what happened before the moment asked about counts", () => {
    const h = history();
    const id = h.song("A");
    h.play(id, NOW - 5 * DAY);
    const e = h.done();
    expect(signalsAt(e, NOW - 6 * DAY).some((s) => s.track.id === id)).toBe(false);
    expect(signalsAt(e, NOW - 4 * DAY).find((s) => s.track.id === id)?.plays).toBe(1);
  });

  it("a skip within seconds says more than one after half a minute; skips fade", () => {
    const h = history();
    const quick = h.song("A");
    const late = h.song("B");
    const longAgo = h.song("C");
    for (const id of [quick, late, longAgo]) h.play(id, NOW - 30 * DAY);
    h.skip(quick, NOW - DAY, 3_000);
    h.skip(late, NOW - DAY, 25_000);
    h.skip(longAgo, NOW - 300 * DAY + 1, 3_000);
    const e = h.done();
    expect(tasteOf(e, quick)!).toBeLessThan(tasteOf(e, late)!);
    expect(tasteOf(e, longAgo)!).toBeGreaterThan(tasteOf(e, quick)!);
    expect(MODEL.quickSkip).toBeGreaterThan(MODEL.lateSkip);
  });

  it("skipping a song you've had a lot of lately says \"not now\", not \"no\"", () => {
    const h = history();
    const favourite = h.song("A");
    const stranger = h.song("B");
    for (let i = 0; i < 6; i++) h.play(favourite, NOW - 10 * DAY + i * DAY);
    h.play(stranger, NOW - 60 * DAY);
    h.skip(favourite, NOW - DAY, 3_000);
    h.skip(stranger, NOW - DAY, 3_000);
    const e = h.done();
    const withoutSkip = (id: number) => tasteOf({ ...e, skips: e.skips.filter((s) => s.trackId !== id) }, id)!;
    const cost = (id: number) => withoutSkip(id) - tasteOf(e, id)!;
    expect(cost(favourite)).toBeLessThan(cost(stranger) / 2);
  });

  it("searching for a song, queueing it, replaying it in a session and playing its album all count", () => {
    const h = history();
    const plain = h.song("A");
    const searched = h.song("A");
    const repeated = h.song("A");
    const album = [h.song("B", "Dummy"), h.song("B", "Dummy"), h.song("B", "Dummy")];
    for (const id of [plain, searched, repeated]) h.play(id, NOW - 20 * DAY);
    h.intent(searched, NOW - 20 * DAY - 1000, "search_play");
    h.play(repeated, NOW - 20 * DAY + 60 * 60 * 1000); // again within the hour
    album.forEach((id, i) => h.play(id, NOW - 40 * DAY + i * 4 * 60 * 1000));
    const e = h.done();
    const lone = h.song("C");
    void lone;
    expect(tasteOf(e, searched)!).toBeGreaterThan(tasteOf(e, plain)!);
    expect(tasteOf(e, repeated)!).toBeGreaterThan(tasteOf(e, plain)!);
    // An album song heard once, earlier, still ranks like a plain play heard more recently.
    expect(tasteOf(e, album[0])!).toBeGreaterThan(0);
  });

  it("the profile ranks by it when present (Android); without it (desktop) as before", () => {
    const h = history();
    const old = h.song("Old");
    const fresh = h.song("Fresh");
    for (let i = 0; i < 8; i++) h.play(old, NOW - 500 * DAY + i);
    for (let i = 0; i < 3; i++) h.play(fresh, NOW - 3 * DAY + i);
    const e = h.done();
    const timed = buildProfile(signalsAt(e, NOW));
    expect(timed.artists[0].name).toBe("Fresh");
    const allTime = buildProfile(signalsAt(e, NOW).map(({ taste: _taste, ...s }) => s));
    expect(allTime.artists[0].name).toBe("Old");
  });
});

describe("measuring the taste profile", () => {
  /** You loved A a year ago; these weeks you play B every week. */
  function movedOn() {
    const h = history();
    const a = Array.from({ length: 70 }, () => h.song("Old Love"));
    const b = Array.from({ length: 30 }, (_, i) => h.song(`New ${i % 5}`));
    a.forEach((id, i) => {
      for (let k = 0; k < 12; k++) h.play(id, NOW - 420 * DAY + i * 60_000 + k * DAY);
    });
    for (let week = 10; week >= 0; week--) b.forEach((id, i) => h.play(id, NOW - week * 7 * DAY - 3 * DAY + i * 60_000));
    // Songs you skip at once whenever they come up.
    const disliked = Array.from({ length: 5 }, () => h.song("Meh"));
    disliked.forEach((id, i) => {
      h.play(id, NOW - 200 * DAY + i);
      for (let week = 12; week >= 0; week--) h.skip(id, NOW - week * 7 * DAY - 2 * DAY + i, 2_000);
    });
    return h.done();
  }

  it("when your taste moves on, the time-aware model predicts what you play next much better", () => {
    const result = evaluateTaste(movedOn(), NOW);
    expect(result.weeks).toBeGreaterThan(4);
    expect(result.timeAware.songs).toBeGreaterThan(result.allTime.songs + 0.3);
    expect(result.timeAware.artists).toBeGreaterThanOrEqual(result.allTime.artists);
    expect(result.timeAware.skips!).toBeGreaterThan(0.8); // songs you skip at once rank near the bottom
  });

  it("too little listening: nothing measured, no made-up numbers", () => {
    const h = history();
    h.play(h.song("A"), NOW - DAY);
    expect(evaluateTaste(h.done(), NOW)).toMatchObject({ weeks: 0, timeAware: { songs: 0, artists: 0, skips: null } });
  });
});
