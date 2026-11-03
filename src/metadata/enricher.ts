import { invoke } from "@tauri-apps/api/core";
import { artistKey, artistsOf, trackKey } from "../recommendations/profile";
import { interpret, type RawTag, type Tag } from "./tags";

/**
 * Looks up music info in the background (Android): the artists you listen to most first,
 * then your best-loved songs; a few at a time, one after another, never in the way of
 * playback (the lookups run in the music service, beside it).
 *
 *  - incremental: only what was never looked up, or not for a month;
 *  - failures wait (a minute, doubling up to a day); a rate limit pauses everything a while;
 *  - a Last.fm key that Last.fm turns down stops being sent (MusicBrainz carries on).
 */

export const STALE_MS = 30 * 24 * 60 * 60 * 1000;
/** Looked up before ListenBrainz's similar artists were asked for too: looked up again, once. */
export const LOOKED_UP_WITHOUT_CROWD_BEFORE = Date.UTC(2026, 10, 3);
/** Looked up per run; the next run follows soon while more is waiting. */
export const BATCH = 20;
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT_PAUSE_MS = 10 * 60 * 1000;
/** Between runs: soon while there's more to do, otherwise a while (new listening adds artists). */
export const NEXT_RUN_SOON_MS = 60 * 1000;
export const NEXT_RUN_IDLE_MS = 30 * 60 * 1000;
/** After a failure (offline, slow network): try again in a while, not at once. */
export const NEXT_RUN_AFTER_FAILURE_MS = 5 * 60 * 1000;

export interface ArtistToLookUp {
  key: string;
  name: string;
  /** A few of their songs: tell them apart from others of the same name. */
  titles?: string[];
}
export interface TrackToLookUp {
  key: string;
  artist: string;
  title: string;
}

type Outcome = "ok" | "not_found" | "rate_limited" | "error" | "skipped" | "bad_key";

export interface ArtistAnswer {
  name: string;
  mbid: string | null;
  country: string | null;
  tags: RawTag[];
  similar: { name: string; match: number }[];
  sources: Record<string, Outcome>;
}
export interface TrackAnswer {
  mbid: string | null;
  releaseYear: number | null;
  album: string | null;
  tags: RawTag[];
  sources: Record<string, Outcome>;
}

export interface Status {
  key: string;
  fetchedAt: number | null;
  retryAt: number | null;
  failures: number;
}

export interface EnricherDeps {
  /** What to look up, most important first. */
  wanted(): Promise<{ artists: ArtistToLookUp[]; tracks: TrackToLookUp[] }>;
  status(kind: "artist" | "track", keys: string[]): Promise<Status[]>;
  lookupArtist(name: string, lastfmKey: string | null, titles: string[]): Promise<ArtistAnswer>;
  lookupTrack(artist: string, title: string, lastfmKey: string | null): Promise<TrackAnswer>;
  saveArtist(found: { key: string; name: string; mbid: string | null; country: string | null; tags: Tag[]; similar: { key: string; name: string; match: number }[] }): Promise<void>;
  saveTrack(found: { key: string; mbid: string | null; releaseYear: number | null; album: string | null; tags: Tag[] }): Promise<void>;
  failed(kind: "artist" | "track", key: string, name: string, retryAt: number): Promise<void>;
  settings(): { enabled: boolean; lastfmKey: string | null; lastfmKeyRejected: boolean };
  keyRejected(): void;
  /** Something new was saved (views refresh). */
  saved(): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * The main providers (MusicBrainz, Last.fm) decide whether an answer is complete; ListenBrainz's
 * similar artists are a bonus, never a reason to wait.
 */
const MAIN = ["musicbrainz", "lastfm"];
const main = (sources: Record<string, Outcome>) => MAIN.map((p) => sources[p]).filter((o): o is Outcome => o !== undefined);
/** A main provider was rate limited or failed: try again later rather than save half an answer. */
const incomplete = (sources: Record<string, Outcome>) => main(sources).some((o) => o === "rate_limited" || o === "error");

export function createEnricher(deps: EnricherDeps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let running: Promise<void> | null = null;
  let timer: unknown = null;
  let pausedUntil = 0;
  let stopped = true;

  const due = (statuses: Status[], keys: string[], at: number) => {
    const byKey = new Map(statuses.map((s) => [s.key, s]));
    return keys.filter((k) => {
      const s = byKey.get(k);
      if (!s) return true;
      if (s.retryAt !== null && s.retryAt > at) return false;
      return s.fetchedAt === null || at - s.fetchedAt > STALE_MS || s.fetchedAt < LOOKED_UP_WITHOUT_CROWD_BEFORE;
    });
  };
  const retryAt = (failures: number) => now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures));

  type Item = { kind: "artist"; a: ArtistToLookUp } | { kind: "track"; t: TrackToLookUp };
  /** Artists whose page was opened: looked up next, before the rest of the batch. */
  const urgent: ArtistToLookUp[] = [];

  /** Looks one artist or song up and saves it: "ok", or how it went wrong. */
  async function lookUpOne(item: Item, lastfmKey: string | null, failures: number): Promise<"ok" | "paused" | "failed"> {
    const itemKey = item.kind === "artist" ? item.a.key : item.t.key;
    const itemName = item.kind === "artist" ? item.a.name : `${item.t.artist} – ${item.t.title}`;
    try {
      const answer =
        item.kind === "artist" ? await deps.lookupArtist(item.a.name, lastfmKey, item.a.titles ?? []) : await deps.lookupTrack(item.t.artist, item.t.title, lastfmKey);
      if (Object.values(answer.sources).includes("bad_key")) deps.keyRejected();
      if (main(answer.sources).includes("rate_limited")) {
        pausedUntil = now() + RATE_LIMIT_PAUSE_MS;
        await deps.failed(item.kind, itemKey, itemName, pausedUntil);
        return "paused";
      }
      if (incomplete(answer.sources)) {
        await deps.failed(item.kind, itemKey, itemName, retryAt(failures));
        return "ok"; // this one waits; the others can go on
      }
      if (item.kind === "artist") {
        const a = answer as ArtistAnswer;
        await deps.saveArtist({
          key: itemKey,
          name: item.a.name,
          mbid: a.mbid,
          country: a.country,
          tags: interpret(a.tags, item.a.name),
          similar: a.similar.map((s) => ({ key: artistKey(s.name), name: s.name, match: s.match })),
        });
      } else {
        const t = answer as TrackAnswer;
        await deps.saveTrack({ key: itemKey, mbid: t.mbid, releaseYear: t.releaseYear, album: t.album, tags: interpret(t.tags, item.t.artist) });
      }
      deps.saved();
      return "ok";
    } catch (e) {
      // Offline, or the service is busy: this one waits, and the run ends (the rest would fail too).
      await deps.failed(item.kind, itemKey, itemName, retryAt(failures)).catch(() => {});
      console.warn("Music info lookup failed:", e);
      return "failed";
    }
  }

  /** The opened artists not known yet (or not for a month), taken off the urgent list. */
  async function takeUrgent(): Promise<{ item: Item; failures: number }[]> {
    const asked = urgent.splice(0);
    if (asked.length === 0) return [];
    const statuses = await deps.status("artist", asked.map((a) => a.key));
    const dueKeys = new Set(due(statuses, asked.map((a) => a.key), now()));
    const failures = new Map(statuses.map((s) => [s.key, s.failures]));
    return asked.filter((a) => dueKeys.has(a.key)).map((a) => ({ item: { kind: "artist", a }, failures: failures.get(a.key) ?? 0 }));
  }

  /** Looks up one batch; says whether more is waiting, or the network failed. */
  async function runOnce(): Promise<"more" | "done" | "failed"> {
    const settings = deps.settings();
    if (!settings.enabled || now() < pausedUntil) return "done";
    const key = settings.lastfmKey && !settings.lastfmKeyRejected ? settings.lastfmKey : null;
    const { artists, tracks } = await deps.wanted();
    const artistStatus = await deps.status("artist", artists.map((a) => a.key));
    const tracksStatus = await deps.status("track", tracks.map((t) => t.key));
    const failuresOf = new Map([...artistStatus, ...tracksStatus].map((s) => [s.key, s.failures]));
    const dueArtists = new Set(due(artistStatus, artists.map((a) => a.key), now()));
    const dueTracks = new Set(due(tracksStatus, tracks.map((t) => t.key), now()));
    const work: Item[] = [
      ...artists.filter((a) => dueArtists.has(a.key)).map((a) => ({ kind: "artist" as const, a })),
      ...tracks.filter((t) => dueTracks.has(t.key)).map((t) => ({ kind: "track" as const, t })),
    ];
    const batch = work.slice(0, BATCH);
    for (let i = 0; ; i++) {
      if (stopped) return "done";
      // An artist page opened meanwhile goes first.
      for (const { item, failures } of await takeUrgent()) {
        const result = await lookUpOne(item, key, failures);
        if (result !== "ok") return result === "failed" ? "failed" : "done";
      }
      if (i >= batch.length) break;
      const item = batch[i];
      const result = await lookUpOne(item, key, failuresOf.get(item.kind === "artist" ? item.a.key : item.t.key) ?? 0);
      if (result !== "ok") return result === "failed" ? "failed" : "done";
    }
    return work.length > BATCH ? "more" : "done";
  }

  const schedule = (ms: number) => {
    if (stopped) return;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void enricher.run();
    }, ms);
  };

  const enricher = {
    /** Runs a batch now (unless one is running), then keeps going in the background. */
    run(): Promise<void> {
      stopped = false;
      return (running ??= runOnce()
        .then((result) =>
          schedule(
            result === "more" ? NEXT_RUN_SOON_MS : result === "failed" ? NEXT_RUN_AFTER_FAILURE_MS : Math.max(NEXT_RUN_IDLE_MS, pausedUntil - now()),
          ),
        )
        .catch((e) => {
          console.warn("Music info lookups stopped:", e);
          schedule(NEXT_RUN_IDLE_MS);
        })
        .finally(() => (running = null)));
    },
    /** Looks this artist up next (their page was opened), unless known already. */
    lookUpSoon(artist: ArtistToLookUp) {
      if (!urgent.some((a) => a.key === artist.key)) urgent.push(artist);
      void enricher.run(); // a run under way picks it up before its next lookup
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
  return enricher;
}

/** The main artist of an artist line ("A, B" → "A"). */
export const mainArtistName = (artistLine: string | null) => artistsOf(artistLine)[0] ?? null;

export { trackKey };

export const tauriLookups = {
  status: (kind: "artist" | "track", keys: string[]) => invoke<Status[]>("metadata_status", { kind, keys }),
  lookupArtist: (name: string, lastfmKey: string | null, titles: string[]) =>
    invoke<ArtistAnswer>("metadata_lookup", { kind: "artist", params: { name, lastfm_key: lastfmKey, titles } }),
  lookupTrack: (artist: string, title: string, lastfmKey: string | null) =>
    invoke<TrackAnswer>("metadata_lookup", { kind: "track", params: { artist, title, lastfm_key: lastfmKey } }),
  saveArtist: (found: Parameters<EnricherDeps["saveArtist"]>[0]) => invoke<void>("metadata_save_artist", { found }),
  saveTrack: (found: Parameters<EnricherDeps["saveTrack"]>[0]) => invoke<void>("metadata_save_track", { found }),
  failed: (kind: "artist" | "track", key: string, name: string, retryAt: number) => invoke<void>("metadata_failed", { kind, key, name, retryAt }),
};
