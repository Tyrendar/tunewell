import { invoke } from "@tauri-apps/api/core";
import { trackKey } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";

/**
 * Volume levelling (Android): each song's loudness as YouTube measures it (decibels above its
 * reference level), turned into a gain so songs play at about the same loudness. Looked up once
 * per song, in the background (playback never waits for it), and kept, so cached and downloaded
 * songs are levelled offline too.
 */

/** Loud songs are turned down this much at most. */
export const MAX_CUT_DB = 12;
/** Quiet songs are turned up this much at most (a quiet piece is meant to be quieter; the limiter guards the peaks). */
export const MAX_BOOST_DB = 6;
/** Songs whose loudness is kept. */
const KEPT = 5000;

/** The gain that brings a song of this loudness to YouTube's reference level. */
export function gainFor(loudnessDb: number | null): number {
  if (loudnessDb === null || !Number.isFinite(loudnessDb)) return 0;
  return Math.round(Math.min(MAX_BOOST_DB, Math.max(-MAX_CUT_DB, -loudnessDb)) * 100) / 100;
}

export interface LoudnessDeps {
  loadSaved(): Promise<unknown>;
  save(values: Record<string, number>): Promise<unknown>;
  lookup(track: SourceTrack): Promise<number | null>;
}

export function createLoudness(deps: LoudnessDeps) {
  /** By song (source:id), oldest first: the oldest are dropped past KEPT. */
  let values = new Map<string, number>();
  let loading: Promise<void> | null = null;
  const inFlight = new Map<string, Promise<number | null>>();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const load = () =>
    (loading ??= deps.loadSaved().then(
      (v) => {
        if (v && typeof v === "object") {
          for (const [k, db] of Object.entries(v as Record<string, unknown>)) if (typeof db === "number") values.set(k, db);
        }
      },
      () => {},
    ));

  const saveSoon = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void deps.save(Object.fromEntries(values)).catch((e) => console.warn("Couldn't save songs' loudness:", e));
    }, 2000);
  };

  return {
    /** Known already (no lookup): null when not known yet. */
    known: (track: SourceTrack) => values.get(trackKey(track)) ?? null,
    /** A song's loudness: kept, or looked up (null when YouTube gives none, or the lookup fails). */
    async of(track: SourceTrack): Promise<number | null> {
      await load();
      const key = trackKey(track);
      const kept = values.get(key);
      if (kept !== undefined) return kept;
      let pending = inFlight.get(key);
      if (!pending) {
        pending = deps.lookup(track).catch(() => null);
        inFlight.set(key, pending);
      }
      const db = await pending;
      inFlight.delete(key);
      if (db !== null) {
        values.set(key, db);
        if (values.size > KEPT) values = new Map([...values].slice(values.size - KEPT));
        saveSoon();
      }
      return db;
    },
    load,
  };
}

export const loudness = createLoudness({
  loadSaved: () => invoke("state_get", { key: "loudness" }),
  save: (values) => invoke("state_set", { key: "loudness", value: values }),
  async lookup(track) {
    if (track.source !== "youtube") return null;
    const r = await invoke<{ loudnessDb: number | null }>("source_browse", { kind: "loudness", params: { source_id: track.sourceId } });
    return typeof r?.loudnessDb === "number" ? r.loudnessDb : null;
  },
});
