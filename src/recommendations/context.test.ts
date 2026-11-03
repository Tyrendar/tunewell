import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import { CONTEXT, learnContext, momentOf, type Moment } from "./context";
import { evaluateTaste } from "./evaluate";
import type { TrackSignals } from "./profile";
import type { TasteEvents } from "./signals";

const MIN = 180_000;
/** Local time, so the parts of the day are the same wherever the tests run. Thursday 1 October 2026. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, 1 + day, hour, minute).getTime();
const NOW = at(70, 12);

function history() {
  const events: TasteEvents = { signals: [], plays: [], skips: [], favorites: [], adds: [], intents: [] };
  let nextId = 1;
  return {
    events,
    song(artist: string) {
      const id = nextId++;
      const track: LibraryTrack = {
        id, source: "t", sourceId: `s${id}`, title: `Song ${id}`, artistId: null, artistName: artist, albumId: null, albumTitle: null,
        durationMs: MIN, artworkUrl: null, thumbnailUrl: null, sourceUrl: null, createdAt: 0, lastPlayedAt: null, playCount: 0, libraryAddedAt: 0,
      };
      const s: TrackSignals = {
        track, plays: 0, totalPlays: 0, completedPlays: 0, avgCompletion: null, recentPlays: 0, skips: 0, lastSkippedAt: null,
        favorite: false, playlistAdds: 0, importedAdds: 0,
      };
      events.signals.push(s);
      return id;
    },
    play(id: number, when: number) {
      events.plays.push({ trackId: id, at: when, listenedMs: MIN, flag: true });
      const s = events.signals.find((x) => x.track.id === id)!;
      s.totalPlays++;
      s.track.playCount++;
    },
    done() {
      events.plays.sort((a, b) => a.at - b.at);
      return events;
    },
  };
}

const asTrack = (events: TasteEvents, id: number) => {
  const t = events.signals.find((s) => s.track.id === id)!.track;
  return { source: t.source, sourceId: t.sourceId, artist: t.artistName };
};
const other = (artist: string, id = "new") => ({ source: "t", sourceId: id, artist });
const NIGHT: Moment = { part: "night", weekend: false };
const MORNING: Moment = { part: "morning", weekend: false };

/** Dark music late at night, bright music in the morning, for ten weeks. */
function habits() {
  const h = history();
  const dark = [h.song("Dark One"), h.song("Dark One"), h.song("Dark Two")];
  const bright = [h.song("Bright One"), h.song("Bright One"), h.song("Bright Two")];
  for (let d = 0; d < 70; d++) {
    dark.forEach((id, i) => h.play(id, at(d, 23, i * 5)));
    bright.forEach((id, i) => h.play(id, at(d, 8, i * 5)));
  }
  return { events: h.done(), dark, bright };
}

describe("moments", () => {
  it("parts of the day, and weekends from Friday night to Sunday evening", () => {
    expect(momentOf(at(0, 8))).toEqual({ part: "morning", weekend: false }); // Thursday morning
    expect(momentOf(at(0, 13)).part).toBe("afternoon");
    expect(momentOf(at(0, 19)).part).toBe("evening");
    expect(momentOf(at(1, 23))).toEqual({ part: "night", weekend: true }); // Friday night
    expect(momentOf(at(2, 2))).toEqual({ part: "night", weekend: true }); // still Friday night
    expect(momentOf(at(2, 14))).toEqual({ part: "afternoon", weekend: true }); // Saturday
    expect(momentOf(at(3, 19))).toEqual({ part: "evening", weekend: true }); // Sunday evening
    expect(momentOf(at(3, 23))).toEqual({ part: "night", weekend: false }); // Sunday night: the week ahead
    expect(momentOf(at(4, 2))).toEqual({ part: "night", weekend: false });
  });
});

describe("habits by time of day", () => {
  it("songs you play at night fit the night, not the morning, and the other way round", () => {
    const { events, dark, bright } = habits();
    const model = learnContext(events, NOW);
    expect(model.lift(asTrack(events, dark[0]), NIGHT)).toBeGreaterThan(0.4);
    expect(model.lift(asTrack(events, dark[0]), MORNING)).toBeLessThan(-0.4);
    expect(model.lift(asTrack(events, bright[0]), MORNING)).toBeGreaterThan(0.4);
    for (const m of [NIGHT, MORNING]) expect(Math.abs(model.lift(asTrack(events, dark[0]), m))).toBeLessThanOrEqual(CONTEXT.maxLift);
  });

  it("a song you haven't played leans on its artist's habits; a new artist on its genres'", () => {
    const { events } = habits();
    const tags = (a: string) => (a.startsWith("Dark") || a === "Stranger" ? [{ tag: "dark ambient", weight: 1 }] : []);
    const model = learnContext(events, NOW, tags);
    expect(model.lift(other("Dark One"), NIGHT)).toBeGreaterThan(0.3);
    expect(model.lift(other("Stranger"), NIGHT)).toBeGreaterThan(0.2); // never played: by its genre
    expect(model.lift(other("Nobody Knows"), NIGHT)).toBeCloseTo(0, 5); // nothing to go by
  });

  it("listening that's the same all day says nothing; neither do a couple of plays", () => {
    const h = history();
    const songs = Array.from({ length: 8 }, (_, i) => h.song(`Artist ${i}`));
    for (let d = 0; d < 30; d++) [8, 13, 19, 23].forEach((hour, i) => h.play(songs[(d + i) % 8], at(d, hour)));
    const once = h.song("Night Once");
    h.play(once, at(40, 23));
    const events = h.done();
    const model = learnContext(events, NOW);
    for (const id of songs) expect(Math.abs(model.lift(asTrack(events, id), NIGHT))).toBeLessThan(0.35);
    expect(model.lift(asTrack(events, once), NIGHT)).toBeLessThan(0.4);
  });

  it("too little listening: no habits at all; and only plays before the moment count", () => {
    const h = history();
    const id = h.song("A");
    for (let d = 0; d < CONTEXT.minPlays - 1; d++) h.play(id, at(d, 23));
    const events = h.done();
    expect(learnContext(events, NOW).lift(asTrack(events, id), NIGHT)).toBe(0);
    const { events: all, dark } = habits();
    expect(learnContext(all, at(0, 0)).plays).toBe(0);
    expect(learnContext(all, at(0, 0)).lift(asTrack(all, dark[0]), NIGHT)).toBe(0);
  });

  it("measured on your history: ranking for the time of day finds more of what you played then", () => {
    const h = history();
    // Many songs for the morning (played a bit more overall), a different many for the night.
    const morning = Array.from({ length: 60 }, (_, i) => h.song(`Morning ${i % 12}`));
    const night = Array.from({ length: 60 }, (_, i) => h.song(`Night ${i % 12}`));
    for (let d = 0; d < 84; d++) {
      for (let i = 0; i < 8; i++) h.play(morning[(d * 8 + i) % 60], at(d, 7, i * 6));
      for (let i = 0; i < 6; i++) h.play(night[(d * 6 + i) % 60], at(d, 23, i * 6));
    }
    const events = h.done();
    const result = evaluateTaste(events, at(84, 12));
    expect(result.context).not.toBeNull();
    expect(result.context!.with).toBeGreaterThan(result.context!.without + 0.1);
  });
});
