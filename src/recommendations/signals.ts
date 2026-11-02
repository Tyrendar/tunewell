import { invoke } from "@tauri-apps/api/core";
import type { LibraryTrack } from "../library/types";
import { trackScore, WEIGHTS, type TrackSignals } from "./profile";

/**
 * Android's taste model: each song's score worked out from every listening event and when it
 * happened, rather than from all-time totals (`trackScore`, kept for the desktop app).
 *
 *  - listening fades: a play counts half as much after PLAY_HALF_LIFE (your taste moves on),
 *    and the last two weeks also count on their own, so a new favourite shows up quickly;
 *  - skips by when: leaving within seconds says "no", leaving after 20+ seconds much less;
 *    they fade too (one skip is never forever);
 *  - strong signs: searching for a song and playing it, putting it next or in the queue,
 *    playing it again in the same session, playing through its album;
 *  - favourites and playlists (what you chose to keep) don't fade.
 *
 * Works out the profile as of any moment from the events before it, which is how its
 * predictions are measured (evaluate.ts).
 */

/** One event (Rust recommendations::TasteEvent). */
export interface TasteEvent {
  trackId: number;
  at: number;
  /** Plays: listened ms; skips: listened ms before leaving. */
  listenedMs: number;
  /** Plays: heard to the end. Adds: imported with a playlist. */
  flag: boolean;
  /** Intents: search_play, play_next, queue_add. */
  kind?: string;
}

/** Everything the profile is made of (Rust recommendations::TasteEvents), events oldest first. */
export interface TasteEvents {
  signals: TrackSignals[];
  plays: TasteEvent[];
  skips: TasteEvent[];
  favorites: TasteEvent[];
  adds: TasteEvent[];
  intents: TasteEvent[];
}

const DAY = 24 * 60 * 60 * 1000;

export const MODEL = {
  playHalfLife: 90 * DAY,
  /** The last weeks on their own: added on top of the long view, at this share. */
  shortTerm: 14 * DAY,
  shortHalfLife: 7 * DAY,
  shortShare: 0.6,
  /** Skips: within QUICK_SKIP a clear "no"; after LATE_SKIP a mild one. */
  quickSkipMs: 10_000,
  lateSkipMs: 20_000,
  quickSkip: 1.5,
  skip: 1.0,
  lateSkip: 0.4,
  skipHalfLife: 60 * DAY,
  maxSkipWeight: 6,
  /** "Not now", not "no": a skip counts 1/(1 + plays/NOT_NOW_PLAYS) of itself, by the song's plays in the two weeks before. */
  notNowWindow: 14 * DAY,
  notNowPlays: 2,
  intents: { search_play: 1.0, play_next: 0.8, queue_add: 0.6 } as Record<string, number>,
  intentHalfLife: 90 * DAY,
  /** Played again within this long: a repeat (each one beyond the first adds this). */
  session: 3 * 60 * 60 * 1000,
  repeat: 0.35,
  /** Three or more songs of one album in a row, each a few minutes apart: an album played through. */
  albumGap: 20 * 60 * 1000,
  albumRun: 3,
  album: 0.25,
  /** Plays from before history was kept (no time known): counted as long ago. */
  untimedPlay: 0.15,
};

const fade = (age: number, halfLife: number) => (age <= 0 ? 1 : 0.5 ** (age / halfLife));

/** Song signals with the time-aware score (`taste`): what `buildProfile` ranks by. */
export type TimedSignals = TrackSignals & { taste: number };

/**
 * Each song's signals as they were at `at` (only events before it; songs with none left out),
 * scored by the time-aware model. `at` = now gives today's profile.
 */
export function signalsAt(events: TasteEvents, at: number): TimedSignals[] {
  const byId = new Map(events.signals.map((s) => [s.track.id, s]));
  const before = (list: TasteEvent[]) => list.filter((e) => e.at < at && byId.has(e.trackId));
  const plays = before(events.plays);
  const group = (list: TasteEvent[]) => {
    const m = new Map<number, TasteEvent[]>();
    for (const e of list) {
      const mine = m.get(e.trackId);
      if (mine) mine.push(e);
      else m.set(e.trackId, [e]);
    }
    return m;
  };
  const playsOf = group(plays);
  const skipsOf = group(before(events.skips));
  const favsOf = group(before(events.favorites));
  const addsOf = group(before(events.adds));
  const intentsOf = group(before(events.intents));
  const historyPlays = group(events.plays.filter((e) => byId.has(e.trackId)));

  // Repeats (the same song again within a session) and albums played through, from the play order.
  const repeats = new Map<number, number>();
  const albums = new Map<number, number>();
  const lastAt = new Map<number, number>();
  let run: TasteEvent[] = [];
  const closeRun = () => {
    if (new Set(run.map((p) => p.trackId)).size >= MODEL.albumRun) {
      for (const p of run) albums.set(p.trackId, (albums.get(p.trackId) ?? 0) + fade(at - p.at, MODEL.playHalfLife));
    }
    run = [];
  };
  const albumOf = (id: number) => byId.get(id)?.track.albumTitle?.trim().toLowerCase() || null;
  for (const p of plays) {
    const previous = lastAt.get(p.trackId);
    if (previous !== undefined && p.at - previous <= MODEL.session) {
      repeats.set(p.trackId, (repeats.get(p.trackId) ?? 0) + fade(at - p.at, MODEL.playHalfLife));
    }
    lastAt.set(p.trackId, p.at);
    const album = albumOf(p.trackId);
    const last = run[run.length - 1];
    if (album && last && albumOf(last.trackId) === album && p.at - last.at <= MODEL.albumGap) run.push(p);
    else {
      closeRun();
      if (album) run = [p];
    }
  }
  closeRun();

  const out: TimedSignals[] = [];
  for (const [id, now] of byId) {
    const mine = playsOf.get(id) ?? [];
    // Plays from before history was kept: what the song's count says beyond its history.
    const untimed = Math.max(0, now.totalPlays - (historyPlays.get(id)?.length ?? 0));
    const skips = skipsOf.get(id) ?? [];
    const favorite = (favsOf.get(id)?.length ?? 0) > 0;
    const adds = addsOf.get(id) ?? [];
    const intents = intentsOf.get(id) ?? [];
    if (mine.length + untimed + skips.length + adds.length + intents.length === 0 && !favorite) continue;

    const duration = now.track.durationMs ?? 0;
    const completion = (p: TasteEvent) => (p.flag ? 1 : duration > 0 ? Math.min(1, p.listenedMs / duration) : 0.8);
    const heard = (p: TasteEvent) => 1 - WEIGHTS.completionShare + WEIGHTS.completionShare * completion(p);
    const longTerm = mine.reduce((sum, p) => sum + heard(p) * fade(at - p.at, MODEL.playHalfLife), 0) + MODEL.untimedPlay * untimed;
    const recent = mine.filter((p) => at - p.at <= MODEL.shortTerm);
    const shortTerm = recent.reduce((sum, p) => sum + heard(p) * fade(at - p.at, MODEL.shortHalfLife), 0);
    const skipWeight = Math.min(
      MODEL.maxSkipWeight,
      skips.reduce((sum, s) => {
        const w = s.listenedMs < MODEL.quickSkipMs ? MODEL.quickSkip : s.listenedMs >= MODEL.lateSkipMs ? MODEL.lateSkip : MODEL.skip;
        // Skipping a song you've had a lot of lately says "not now" more than "no".
        const lately = mine.filter((p) => p.at < s.at && s.at - p.at <= MODEL.notNowWindow).length;
        return sum + (w * fade(at - s.at, MODEL.skipHalfLife)) / (1 + lately / MODEL.notNowPlays);
      }, 0),
    );
    const intent = intents.reduce((sum, e) => sum + (MODEL.intents[e.kind ?? ""] ?? 0) * fade(at - e.at, MODEL.intentHalfLife), 0);
    const manual = adds.filter((a) => !a.flag).length;
    const imported = adds.length - manual;
    const totalPlays = mine.length + untimed;
    const taste =
      WEIGHTS.play * Math.log1p(longTerm) +
      (totalPlays >= WEIGHTS.replayAt ? WEIGHTS.replayBonus : 0) +
      MODEL.shortShare * Math.log1p(shortTerm) +
      MODEL.repeat * (repeats.get(id) ?? 0) +
      MODEL.album * Math.min(3, albums.get(id) ?? 0) +
      intent +
      (favorite ? WEIGHTS.favorite : 0) +
      WEIGHTS.playlistAdd * Math.min(manual, WEIGHTS.maxCountedAdds) +
      WEIGHTS.importedAdd * Math.min(imported, WEIGHTS.maxCountedAdds) -
      WEIGHTS.skip * skipWeight;

    const lastPlayed = mine.length > 0 ? mine[mine.length - 1].at : null;
    const track: LibraryTrack = { ...now.track, playCount: totalPlays, lastPlayedAt: lastPlayed };
    out.push({
      ...now,
      track,
      plays: mine.length,
      totalPlays,
      completedPlays: mine.filter((p) => p.flag).length,
      avgCompletion: mine.length > 0 && duration > 0 ? mine.reduce((sum, p) => sum + completion(p), 0) / mine.length : now.avgCompletion,
      recentPlays: mine.filter((p) => at - p.at <= 30 * DAY).length,
      skips: skips.length,
      lastSkippedAt: skips.length > 0 ? skips[skips.length - 1].at : null,
      favorite,
      playlistAdds: manual,
      importedAdds: imported,
      taste: Math.round(taste * 1000) / 1000,
    });
  }
  return out;
}

/** Desktop's all-time score for the same signals (to compare the two). */
export const allTimeScore = (s: TrackSignals) => trackScore(s);

export const loadTasteEvents = () => invoke<TasteEvents>("taste_events");
