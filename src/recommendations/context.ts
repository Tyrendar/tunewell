import { artistKey, artistsOf, trackKey } from "./profile";
import type { TasteEvents } from "./signals";

/**
 * When you listen to what (Android): your habits by time of day and weekday or weekend, learned
 * from when you played each song. Some people play mellow or darker music at night and
 * something brighter in the morning, others the same all day; this finds out which, and how much.
 *
 * For a song, the question is: of its plays, how many fell in this part of the day, against how
 * much of all your listening falls there? A song (or artist, or kind of music) you play at night
 * twice as often as music in general gets a positive lift at night, and a negative one in the morning.
 *
 * Little evidence says little: a song's share leans on its artist's, an artist's on its genres'
 * and moods', and those on your listening as a whole, until there are enough plays to go by.
 */

export type DayPart = "morning" | "afternoon" | "evening" | "night";

/** A moment, as the context sees it: the part of the day, and weekday or weekend. */
export interface Moment {
  part: DayPart;
  weekend: boolean;
}

export const DAY_PARTS: DayPart[] = ["morning", "afternoon", "evening", "night"];

const DAY = 24 * 60 * 60 * 1000;

export const CONTEXT = {
  /** Habits change: a play counts half as much after this long. */
  halfLife: 180 * DAY,
  /** Plays a song (or artist, or tag) needs before its own share counts as much as what it leans on. */
  prior: 10,
  /** At most this much lift either way (a log ratio: 1 is about 2.7 times as likely). */
  maxLift: 1,
  /** Fewer timed plays than this: no habits are told apart yet. */
  minPlays: 40,
};

/** Morning 5–11, afternoon 11–17, evening 17–22, night 22–5, in the phone's local time. */
export function momentOf(at: number): Moment {
  const d = new Date(at);
  const h = d.getHours();
  const part: DayPart = h >= 5 && h < 11 ? "morning" : h >= 11 && h < 17 ? "afternoon" : h >= 17 && h < 22 ? "evening" : "night";
  // Friday night and Saturday night belong to the weekend; Sunday night to the week ahead.
  const day = h < 5 ? (d.getDay() + 6) % 7 : d.getDay();
  return { part, weekend: day === 6 || day === 0 ? !(day === 0 && part === "night") : day === 5 && part === "night" };
}

export const momentKey = (m: Moment) => `${m.weekend ? "weekend" : "week"} ${m.part}`;

/** The song's artist line and source id, as both library and source tracks have them. */
export interface ContextTrack {
  source: string;
  sourceId: string;
  artist: string | null;
}

export interface ContextModel {
  /** Timed plays it was learned from (0: nothing known; lifts are all 0). */
  plays: number;
  /** How much more (above 0) or less you play this song, or its kind of music, at this moment. */
  lift(track: ContextTrack, at: Moment): number;
}

interface Counts {
  total: number;
  part: Record<DayPart, number>;
  weekend: number;
}
const emptyCounts = (): Counts => ({ total: 0, part: { morning: 0, afternoon: 0, evening: 0, night: 0 }, weekend: 0 });
/** `a` without `share` of `b` (a level's evidence without what the level below it brings). */
const less = (a: Counts | undefined, b: Counts | undefined, share = 1): Counts | undefined => {
  if (!a || !b) return a;
  const sub = (x: number, y: number) => Math.max(0, x - share * y);
  return {
    total: sub(a.total, b.total),
    part: { morning: sub(a.part.morning, b.part.morning), afternoon: sub(a.part.afternoon, b.part.afternoon), evening: sub(a.part.evening, b.part.evening), night: sub(a.part.night, b.part.night) },
    weekend: sub(a.weekend, b.weekend),
  };
};
const addTo = (c: Counts, m: Moment, w: number) => {
  c.total += w;
  c.part[m.part] += w;
  if (m.weekend) c.weekend += w;
};

/** An artist's tags for this (genres, moods, scenes), weighted 0..1. */
export type TagsOf = (artist: string) => { tag: string; weight: number }[];

/** Habits from the plays before `at` (each fading with age). `tagsOf`: music info, if known. */
export function learnContext(events: TasteEvents, at: number, tagsOf?: TagsOf): ContextModel {
  const byId = new Map(events.signals.map((s) => [s.track.id, s.track]));
  const all = emptyCounts();
  const tracks = new Map<string, Counts>();
  const artists = new Map<string, Counts>();
  const tags = new Map<string, Counts>();
  const tagsMemo = new Map<string, { tag: string; weight: number }[]>();
  const tagsFor = (artist: string) => {
    let t = tagsMemo.get(artist);
    if (!t) tagsMemo.set(artist, (t = tagsOf?.(artist) ?? []));
    return t;
  };
  const counts = (m: Map<string, Counts>, k: string) => {
    let c = m.get(k);
    if (!c) m.set(k, (c = emptyCounts()));
    return c;
  };
  let plays = 0;
  for (const p of events.plays) {
    const track = byId.get(p.trackId);
    if (!track || p.at >= at) continue;
    const m = momentOf(p.at);
    const w = 0.5 ** (Math.max(0, at - p.at) / CONTEXT.halfLife);
    plays++;
    addTo(all, m, w);
    addTo(counts(tracks, trackKey(track)), m, w);
    const artist = artistsOf(track.artistName)[0];
    if (!artist) continue;
    addTo(counts(artists, artistKey(artist)), m, w);
    for (const t of tagsFor(artist)) addTo(counts(tags, t.tag), m, w * t.weight);
  }
  if (plays < CONTEXT.minPlays || all.total <= 0) return { plays, lift: () => 0 };

  const k = CONTEXT.prior;
  // A share of n out of total, leaning on `prior` (the share it falls back on) with k plays' worth.
  const shrunk = (n: number, total: number, prior: number) => (n + k * prior) / (total + k);
  const baseOf = (m: Moment) => ({
    part: shrunk(all.part[m.part], all.total, 0.25),
    weekend: shrunk(m.weekend ? all.weekend : all.total - all.weekend, all.total, m.weekend ? 2 / 7 : 5 / 7),
  });
  const shareOf = (c: Counts | undefined, m: Moment, prior: { part: number; weekend: number }) =>
    c
      ? {
          part: shrunk(c.part[m.part], c.total, prior.part),
          weekend: shrunk(m.weekend ? c.weekend : c.total - c.weekend, c.total, prior.weekend),
        }
      : prior;

  return {
    plays,
    lift(track, m) {
      const base = baseOf(m);
      const artist = artistsOf(track.artist)[0];
      // Each level leans on the one above it without its own plays (so they aren't counted twice).
      const song = tracks.get(trackKey(track));
      const artistAll = artist ? artists.get(artistKey(artist)) : undefined;
      // Its kind of music: its tags' shares (from other artists), weighted by how well each describes the artist.
      let byTags = base;
      const own = artist ? tagsFor(artist).filter((t) => tags.has(t.tag)) : [];
      const weight = own.reduce((sum, t) => sum + t.weight, 0);
      if (weight > 0) {
        const shares = own.map((t) => ({ w: t.weight, s: shareOf(less(tags.get(t.tag), artistAll, t.weight), m, base) }));
        byTags = {
          part: shares.reduce((sum, x) => sum + x.w * x.s.part, 0) / weight,
          weekend: shares.reduce((sum, x) => sum + x.w * x.s.weekend, 0) / weight,
        };
      }
      const byArtist = shareOf(less(artistAll, song), m, byTags);
      const bySong = shareOf(song, m, byArtist);
      const lift = Math.log(bySong.part / base.part) + Math.log(bySong.weekend / base.weekend);
      return Math.max(-CONTEXT.maxLift, Math.min(CONTEXT.maxLift, Math.round(lift * 1000) / 1000));
    },
  };
}

/** How a song you have ranks for this moment: how much you like it, then how well it fits now. */
export const CONTEXT_RANK = { fit: 1.2 };
export const rankForMoment = (score: number, lift: number) => Math.log1p(Math.max(0, score)) + CONTEXT_RANK.fit * lift;
