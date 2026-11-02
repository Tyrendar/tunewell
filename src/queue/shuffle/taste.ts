import { followStore } from "../../artists/followStore";
import { toSourceTrack } from "../../library/types";
import { buildProfile, type TasteProfile, type TrackSignals } from "../../recommendations/profile";
import { loadTasteEvents, signalsAt } from "../../recommendations/signals";
import type { SourceTrack } from "../../sources";

/** The taste profile is read again when older than this (when a Smart shuffle starts). */
export const TASTE_MAX_AGE_MS = 5 * 60 * 1000;

export interface ShuffleTasteDeps {
  signals(): Promise<TrackSignals[]>;
  followed(): Promise<string[]>;
  now?: () => number;
}

/**
 * Your taste for Smart Shuffle (Android): the same profile recommendations use (Taste DNA),
 * read from your listening, kept here so a shuffle can be ordered at once; read again in the
 * background when it gets old. Also lists your songs for "Shuffle library".
 */
export function createShuffleTaste(deps: ShuffleTasteDeps) {
  const now = deps.now ?? Date.now;
  let profile: TasteProfile | null = null;
  let signals: TrackSignals[] = [];
  let readAt = -Infinity;
  let reading: Promise<void> | null = null;

  const read = () =>
    (reading ??= (async () => {
      try {
        const [all, followed] = await Promise.all([deps.signals(), deps.followed().catch(() => [])]);
        signals = all;
        profile = buildProfile(all, { followed });
        readAt = now();
      } catch (e) {
        console.warn("Couldn't read your taste for shuffle:", e);
      } finally {
        reading = null;
      }
    })());

  return {
    profile: () => profile,
    /** Reads the profile again if it's older than `maxAgeMs` (the current one stays meanwhile). */
    refresh(maxAgeMs = TASTE_MAX_AGE_MS): Promise<void> {
      return now() - readAt >= maxAgeMs ? read() : Promise.resolve();
    },
    /** Your songs: everything in your library, and your favorites. */
    async librarySongs(): Promise<SourceTrack[]> {
      await this.refresh(0);
      if (readAt === -Infinity) throw new Error("Couldn't read your library.");
      return signals.filter((s) => s.track.libraryAddedAt !== null || s.favorite).map((s) => toSourceTrack(s.track));
    },
  };
}

export const shuffleTaste = createShuffleTaste({
  // The time-aware taste model (this is Android's shuffle).
  signals: () => loadTasteEvents().then((events) => signalsAt(events, Date.now())),
  followed: async () => {
    await followStore.load();
    return followStore.getState().artists.map((a) => a.name);
  },
});
