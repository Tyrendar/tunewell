import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { artistApi } from "../artists/artistStore";
import { followStore } from "../artists/followStore";
import { errorMessage } from "../lib/errors";
import { platform } from "../platform";
import { toSourceError } from "../sources/tauriSource";
import type { DiscoverFeed, SourceTrack } from "../sources/types";
import { momentOf } from "./context";
import {
  madeForAnotherMoment, recommend, RECOMMENDATIONS_VERSION, type LearnedRanking, type MusicInfo, type RecContext, type RecSource, type Recommendations,
} from "./engine";
import { buildProfile, type TasteProfile, type TrackSignals } from "./profile";
import { loadTasteEvents, signalsAt, type TasteEvents } from "./signals";

/** Recommendations are rebuilt in the background when older than this. */
export const REFRESH_AFTER_MS = 12 * 60 * 60 * 1000;

export interface RecommendationsDeps {
  loadSaved(): Promise<unknown>;
  save(recs: Recommendations): Promise<void>;
  signals(): Promise<TrackSignals[]>;
  /** Names of the artists you follow (they count toward your taste). */
  followed?(): Promise<string[]>;
  source: RecSource;
  /** Music info (Android): genres, similar artists and your genre taste, for the profile being used. */
  music?(profile: TasteProfile): Promise<MusicInfo | null>;
  /** What's been learned from how recommendations went (Android). */
  learned?(profile: TasteProfile): Promise<LearnedRanking | null>;
  /** Your habits by time of day, for this moment (Android): sets are then made again for each part of the day. */
  context?(now: number): Promise<RecContext | null>;
  now?: () => number;
}

export interface RecommendationsState {
  recs: Recommendations | null;
  /** First load (nothing to show yet). */
  loading: boolean;
  /** A new set is being made in the background (the current one stays on screen). */
  updating: boolean;
  error: string | null;
}

/** Saved recommendations, if they look right (anything else is ignored and rebuilt). */
export function parseSaved(value: unknown): Recommendations | null {
  const v = value as Partial<Recommendations> | null;
  if (!v || typeof v.generatedAt !== "number" || !Array.isArray(v.recommended) || !v.newReleases || typeof v.shown !== "object") return null;
  return v as Recommendations;
}

export function createRecommendationsStore(deps: RecommendationsDeps) {
  const now = deps.now ?? Date.now;
  let state: RecommendationsState = { recs: null, loading: false, updating: false, error: null };
  let loaded = false;
  /** Asked to refresh while already refreshing: once more when done (with the newer profile). */
  let again = false;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<RecommendationsState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  async function makeProfile(): Promise<TasteProfile> {
    const [signals, followed] = await Promise.all([deps.signals(), deps.followed?.().catch(() => []) ?? []]);
    return buildProfile(signals, { followed });
  }

  async function refresh() {
    if (state.updating) {
      again = true;
      return;
    }
    set({ updating: true, error: null });
    try {
      const profile = await makeProfile();
      // Without music info (not looked up yet, or unavailable), recommendations are made as before.
      const music = (await deps.music?.(profile).catch(() => null)) ?? undefined;
      const learned = (await deps.learned?.(profile).catch(() => null)) ?? undefined;
      const at = now();
      const context = (await deps.context?.(at).catch(() => null)) ?? undefined;
      const recs = await recommend(profile, deps.source, state.recs?.shown ?? {}, at, Math.random, music, learned, context);
      set({ recs });
      await deps.save(recs).catch((e) => console.warn("Couldn't save recommendations:", e));
    } catch (e) {
      set({ error: errorMessage(e) }); // the previous set stays on screen
    } finally {
      set({ updating: false, loading: false });
    }
    if (again) {
      again = false;
      await refresh();
    }
  }

  async function load() {
    if (loaded) return;
    loaded = true;
    set({ loading: true });
    let saved: Recommendations | null = null;
    try {
      saved = parseSaved(await deps.loadSaved());
    } catch {
      // Unreadable: rebuilt below.
    }
    set({ recs: saved, loading: !saved });
    // Old, or made the way recommendations used to be made, or (Android) for another part of the
    // day: a new set (the old one shows meanwhile).
    if (
      !saved ||
      now() - saved.generatedAt > REFRESH_AFTER_MS ||
      saved.version !== RECOMMENDATIONS_VERSION ||
      (deps.context && madeForAnotherMoment(saved, momentOf(now())))
    ) {
      await refresh();
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Shows the saved set at once; rebuilds it in the background if missing or old. */
    load,
    /** Back in the app (Android): a new set if this one was made for another part of the day. */
    async resumed() {
      if (!loaded || !deps.context || !state.recs || state.updating) return;
      if (madeForAnotherMoment(state.recs, momentOf(now()))) await refresh();
    },
    refresh,
    /** Your taste profile as it is now (what recommendations are made from). */
    profile: makeProfile,
    /** Music info for a profile (Android; null without it). */
    music: (profile: TasteProfile) => deps.music?.(profile).catch(() => null) ?? Promise.resolve(null),
    /** The taste profile changed (something was left out of it): a new set, whatever the saved one's age. */
    async changed() {
      if (!loaded) await load();
      await refresh();
    },
  };
}

export type RecommendationsStore = ReturnType<typeof createRecommendationsStore>;

const call = async <T,>(command: string, args: Record<string, unknown> = {}) => {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw toSourceError(e);
  }
};

/** Artist ids found by name, remembered for the session. */
const artistIds = new Map<string, string>();

export const tauriRecSource: RecSource = {
  async artist(ref) {
    let id = ref.id ?? artistIds.get(ref.name.toLowerCase()) ?? null;
    if (!id) {
      id = (await artistApi.find(ref.name)).id;
      artistIds.set(ref.name.toLowerCase(), id);
    }
    return artistApi.get(id);
  },
  similar: (track: SourceTrack) => call<SourceTrack[]>("source_similar_tracks", { sourceId: track.sourceId }),
  discover: () => call<DiscoverFeed>("source_discover"),
};

/** Android: the listening events the latest profile was made from (time of day is learned from the same). */
let latestEvents: Promise<TasteEvents> | null = null;

export const recommendationsStore = createRecommendationsStore({
  loadSaved: () => invoke("state_get", { key: "recommendations" }),
  save: (recs) => invoke("state_set", { key: "recommendations", value: recs }),
  // Android: the time-aware taste model (recent listening, quick skips, searches and queueing).
  signals: platform.isAndroid
    ? () => (latestEvents = loadTasteEvents()).then((events) => signalsAt(events, Date.now()))
    : () => invoke<TrackSignals[]>("recommendation_signals"),
  followed: async () => {
    await followStore.load();
    return followStore.getState().artists.map((a) => a.name);
  },
  source: tauriRecSource,
  music: platform.isAndroid ? (profile) => import("../metadata/musicInfo").then((m) => m.musicInfoFor(profile)) : undefined,
  learned: platform.isAndroid ? (profile) => import("./connectLearning").then((m) => m.learnedRankingFor(profile)) : undefined,
  context: platform.isAndroid
    ? async (at) => (latestEvents ? import("./connectContext").then(async (m) => m.contextFor(await latestEvents!, at)) : null)
    : undefined,
});

export function useRecommendations() {
  return useSyncExternalStore(recommendationsStore.subscribe, recommendationsStore.getState);
}
