import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { artistApi } from "../artists/artistStore";
import { followStore } from "../artists/followStore";
import { browseApi } from "../browse/browseApi";
import { errorMessage } from "../lib/errors";
import { tagLabel } from "../metadata/tags";
import { platform } from "../platform";
import type { Recommendations } from "../recommendations/engine";
import { artistsOf, trackKey, type TasteProfile } from "../recommendations/profile";
import { recommendationsStore, tauriRecSource } from "../recommendations/store";
import type { SourceTrack } from "../sources/types";
import { GENRE_CHOICES } from "../taste/genreChoices";
import { likedGenres, type LikedGenre } from "../taste/likedGenres";
import { toSourceTrack } from "../library/types";
import {
  dailyMix, discoverWeekly, genreMix, knownArtists, onRepeat, planDailyMixes, releaseRadar, yourSongs, type Mix, type MixKind, type NewRelease,
} from "./build";

/** A release without a year counts as new this long after it was found. */
const NEW_FOR_MS = 28 * 24 * 60 * 60 * 1000;
/** Releases fetched for Release Radar. */
const RELEASES = 12;
/** Your favourite songs whose radios fill Discover Weekly. */
const DISCOVER_SEEDS = 5;
/** Genres you like that get a mix. */
const GENRE_MIXES = 3;
/** Popular songs taken from each of a genre's artists. */
const PER_GENRE_ARTIST = 3;

export interface MixInputs {
  profile: TasteProfile;
  recs: Recommendations;
  /** An artist's main genre (music info), or null when unknown; null: no music info. */
  genreOf: ((artist: string) => string | null) | null;
  liked: LikedGenre[];
  /** Releases by artists you follow, newest first, with when they were found (0: already out). */
  followedReleases: { id: string; artist: string; kind: string | null; year: string | null; foundAt: number }[];
}

export interface MixesDeps {
  loadSaved(): Promise<unknown>;
  save(saved: SavedMixes): Promise<void>;
  /** What mixes are made from (null: recommendations aren't ready yet). */
  inputs(): Promise<MixInputs | null>;
  /** Songs like this one (a radio), not including it. */
  similar(track: SourceTrack): Promise<SourceTrack[]>;
  /** A release's songs. */
  release(id: string): Promise<SourceTrack[]>;
  /** The popular songs of these artists (by name), each artist's in turn. */
  popularBy(names: string[], each: number): Promise<SourceTrack[]>;
  now?: () => number;
}

export interface SavedMixes {
  mixes: Mix[];
  /** Last Discover Weekly's songs (not repeated the next week). */
  lastDiscover: string[];
}

export interface MixesState {
  mixes: Mix[];
  loaded: boolean;
  making: boolean;
  error: string | null;
}

/** The mixes of each kind, made together (all Daily Mixes at once, say). */
const GROUPS: MixKind[] = ["daily", "on-repeat", "discover-weekly", "release-radar", "genre"];

function parse(value: unknown): SavedMixes {
  const v = value as Partial<SavedMixes> | null;
  const mixes = Array.isArray(v?.mixes)
    ? v.mixes.filter((m): m is Mix => !!m && typeof m.id === "string" && Array.isArray(m.tracks) && typeof m.validUntil === "number")
    : [];
  return { mixes, lastDiscover: Array.isArray(v?.lastDiscover) ? v.lastDiscover.filter((k): k is string => typeof k === "string") : [] };
}

/**
 * A release out lately: from this year (or, early in the year, last year); without a year, found
 * lately. When it was found isn't enough: following an artist again can find old releases.
 */
export function isRecent(r: { year: string | null; foundAt: number }, at: number): boolean {
  const now = new Date(at);
  const year = Number(r.year);
  if (!r.year || !Number.isFinite(year)) return r.foundAt > at - NEW_FOR_MS;
  return year === now.getFullYear() || (year === now.getFullYear() - 1 && now.getMonth() < 2);
}

/** In the order Home shows them: Daily Mixes, then Discover Weekly, Release Radar, On Repeat and genre mixes. */
const ORDER: Record<MixKind, number> = { daily: 0, "discover-weekly": 1, "release-radar": 2, "on-repeat": 3, genre: 4 };
export const sortMixes = (mixes: Mix[]) => [...mixes].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.id.localeCompare(b.id, undefined, { numeric: true }));

export function createMixesStore(deps: MixesDeps) {
  const now = deps.now ?? Date.now;
  let state: MixesState = { mixes: [], loaded: false, making: false, error: null };
  let lastDiscover: string[] = [];
  let loading: Promise<void> | null = null;
  let making: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<MixesState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  const radio = (t: SourceTrack) => deps.similar(t).catch(() => [] as SourceTrack[]);

  async function makeGroup(kind: MixKind, input: MixInputs, at: number): Promise<Mix[]> {
    const { profile, recs, genreOf } = input;
    const known = knownArtists(profile);
    switch (kind) {
      case "daily": {
        const plans = planDailyMixes(profile, genreOf);
        const pools = [...recs.recommended, ...recs.discover, ...(recs.genreDeeper?.tracks ?? []), ...(recs.genreNext?.tracks ?? []), ...(recs.rightNow ?? [])];
        const mixes: Mix[] = [];
        for (const [i, plan] of plans.entries()) {
          // New songs that fit: recommendations of its genre, and a radio of its best-liked song.
          const fitting = plan.by === "genre" ? pools.filter((t) => genreOf?.(artistsOf(t.artist)[0] ?? "") === plan.around) : [];
          const seed = toSourceTrack(plan.own[0].signals.track);
          mixes.push(dailyMix(i + 1, plan, [...fitting, ...(await radio(seed))], known, tagLabel, at));
        }
        return mixes;
      }
      case "on-repeat": {
        const m = onRepeat(profile, at);
        return m ? [m] : [];
      }
      case "discover-weekly": {
        const found = [
          ...recs.discover, ...(recs.genreDeeper?.tracks ?? []), ...(recs.genreNext?.tracks ?? []), ...recs.recommended,
          ...(recs.becauseYouListen?.tracks ?? []), ...(recs.moreLikeThis?.tracks ?? []), ...(recs.rightNow ?? []),
        ];
        const seeds = yourSongs(profile).slice(0, DISCOVER_SEEDS).map((t) => toSourceTrack(t.signals.track));
        const radios = (await Promise.all(seeds.map(radio))).flat();
        const m = discoverWeekly([...found, ...radios], known, new Set(lastDiscover), at);
        if (m) lastDiscover = m.tracks.map(trackKey);
        return m ? [m] : [];
      }
      case "release-radar": {
        const fresh = input.followedReleases.filter((r) => isRecent(r, at));
        const wanted = [
          ...fresh.map((r) => ({ id: r.id, artist: r.artist, kind: r.kind, followed: true })),
          ...recs.newReleases.fromYourArtists.map((r) => ({ id: r.id, artist: r.artist, kind: r.kind, followed: false })),
        ].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i).slice(0, RELEASES);
        const releases: NewRelease[] = [];
        for (const r of wanted) {
          const tracks = await deps.release(r.id).catch(() => [] as SourceTrack[]);
          if (tracks.length) releases.push({ artist: r.artist, kind: r.kind, tracks, followed: r.followed });
        }
        const m = releaseRadar(releases, at);
        return m ? [m] : [];
      }
      case "genre": {
        const mixes: Mix[] = [];
        for (const g of input.liked.slice(0, GENRE_MIXES)) {
          const choice = GENRE_CHOICES.find((c) => c.tag === g.tag);
          if (!choice) continue;
          const popular = await deps.popularBy(choice.artists, PER_GENRE_ARTIST).catch(() => [] as SourceTrack[]);
          const own = genreOf
            ? yourSongs(profile).filter((t) => genreOf(artistsOf(t.signals.track.artistName)[0] ?? "") === g.tag).map((t) => toSourceTrack(t.signals.track))
            : [];
          const m = genreMix(g.tag, choice.label, popular, own, at);
          if (m) mixes.push(m);
        }
        return mixes;
      }
    }
  }

  async function make(force: boolean) {
    const at = now();
    const due = GROUPS.filter((kind) => force || !state.mixes.some((m) => m.kind === kind && m.validUntil > at));
    // Genre mixes also follow the genres you like: one added or taken away is made again.
    const likedIds = new Set(likedGenres.getState().map((g) => `genre-${g.tag.replace(/[^a-z0-9]+/gi, "-")}`));
    const genreIds = new Set(state.mixes.filter((m) => m.kind === "genre").map((m) => m.id));
    if (!due.includes("genre") && (likedIds.size !== genreIds.size || [...likedIds].some((id) => !genreIds.has(id)))) due.push("genre");
    if (due.length === 0) return;
    const input = await deps.inputs();
    if (!input) return;
    set({ making: true, error: null });
    try {
      let mixes = state.mixes;
      for (const kind of due) {
        const made = await makeGroup(kind, input, at);
        mixes = [...mixes.filter((m) => m.kind !== kind), ...made];
        set({ mixes: sortMixes(mixes) }); // each kind shows as soon as it's made
      }
      await deps.save({ mixes: state.mixes, lastDiscover }).catch((e) => console.warn("Couldn't save your mixes:", e));
    } catch (e) {
      set({ error: errorMessage(e) });
    } finally {
      set({ making: false });
    }
  }

  const store = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= deps.loadSaved().then(
        (v) => {
          const saved = parse(v);
          lastDiscover = saved.lastDiscover;
          set({ mixes: sortMixes(saved.mixes), loaded: true });
        },
        () => set({ loaded: true }),
      );
      return loading;
    },
    /** Makes the mixes that are due (or missing); the rest stay as they are. */
    async update(force = false) {
      await store.load();
      making ??= make(force).finally(() => (making = null));
      return making;
    },
    get: (id: string) => state.mixes.find((m) => m.id === id) ?? null,
  };
  return store;
}

export const mixesStore = createMixesStore({
  loadSaved: () => (platform.isAndroid ? invoke("state_get", { key: "mixes" }) : Promise.resolve(null)),
  save: (saved) => invoke("state_set", { key: "mixes", value: saved }),
  async inputs() {
    const recs = recommendationsStore.getState().recs;
    if (!recs) return null;
    const [profile] = await Promise.all([recommendationsStore.profile(), likedGenres.load(), followStore.load()]);
    const music = await recommendationsStore.music(profile);
    const genreOf = music?.genresOf
      ? (name: string) => {
          const top = [...music.genresOf!(name)].sort((a, b) => b[1] - a[1])[0];
          return top ? top[0] : null;
        }
      : null;
    const releases = followStore.getState().releases;
    return {
      profile, recs, genreOf, liked: likedGenres.getState(),
      followedReleases: releases.map((r) => ({ id: r.id, artist: r.artist, kind: r.kind, year: r.year, foundAt: r.foundAt })).sort((a, b) => b.foundAt - a.foundAt),
    };
  },
  similar: (track) => tauriRecSource.similar(track),
  release: (id) => artistApi.album(id).then((a) => a.tracks),
  async popularBy(names, each) {
    const artists = await browseApi.artists(names);
    const pages = await Promise.all(artists.map((a) => artistApi.get(a.id).catch(() => null)));
    const lists = pages.map((p) => (p ? p.popular.slice(0, each) : []));
    // Each artist's in turn, so no one artist's songs bunch up.
    const out: SourceTrack[] = [];
    for (let i = 0; i < each; i++) for (const l of lists) if (l[i]) out.push(l[i]);
    return out;
  },
});

export function useMixes() {
  return useSyncExternalStore(mixesStore.subscribe, mixesStore.getState);
}
