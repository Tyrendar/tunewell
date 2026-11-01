import type { SourceTrack } from "../sources";

/** Songs heard within this long count as "recently heard" (shuffle plays them last). */
export const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
/** Plays read from history at startup. */
const HISTORY_LIMIT = 500;

type Played = { source: string; sourceId: string };
const keyOf = (t: Played) => `${t.source}:${t.sourceId}`;

/**
 * When each song was last heard (a counted play): filled from
 * listening history at startup and kept up to date as plays are counted.
 */
export function createRecentPlays(now: () => number = Date.now) {
  const heardAt = new Map<string, number>();
  return {
    heard(track: Played, at: number) {
      const key = keyOf(track);
      if (at > (heardAt.get(key) ?? 0)) heardAt.set(key, at);
    },
    /** When the song was last heard, if within the last week. */
    lastHeard(track: SourceTrack): number | undefined {
      const at = heardAt.get(keyOf(track));
      return at !== undefined && now() - at < RECENT_MS ? at : undefined;
    },
    /** When the song was last heard, however long ago (as far back as the history read). */
    heardAt(track: Played): number | undefined {
      return heardAt.get(keyOf(track));
    },
    async load(history: (before: number | null, limit: number) => Promise<{ startedAt: number; track: Played }[]>) {
      try {
        for (const e of await history(null, HISTORY_LIMIT)) this.heard(e.track, e.startedAt);
      } catch (e) {
        console.warn("Couldn't read listening history for shuffle:", e);
      }
    },
  };
}

export const recentPlays = createRecentPlays();
