import { invoke } from "@tauri-apps/api/core";
import { toSourceError } from "../sources/tauriSource";
import type { ArtistSummary, PlaylistPreview, PlaylistResult, Release } from "../sources/types";

/** A genre or mood to browse, with YouTube Music's color for it. */
export interface Genre {
  id: string;
  title: string;
  color: string | null;
}

export interface GenreGroup {
  /** "Moods & moments", "Genres". */
  title: string;
  items: Genre[];
}

/** A genre's page: its playlists and albums, by shelf ("Featured playlists", "Albums"...). */
export interface GenrePage {
  title: string | null;
  shelves: { title: string; playlists: PlaylistResult[]; albums: Release[] }[];
}

export type ChartArtist = ArtistSummary & { rank: number | null; trend: "up" | "down" | "neutral" | null };

/** What's popular in a country ("ZZ": the world). */
export interface Charts {
  country: string;
  /** The countries with charts. */
  countries: string[];
  playlists: PlaylistResult[];
  artists: ChartArtist[];
}

/** A podcast show; its id ("MPSP…") opens as a collection. */
export type PodcastShow = PlaylistResult;

/** Kept while browsing, so going back is instant. */
const KEEP_MS = 30 * 60 * 1000;
const kept = new Map<string, { at: number; value: Promise<unknown> }>();

function browse<T>(kind: string, params: Record<string, unknown> = {}): Promise<T> {
  const key = `${kind}:${JSON.stringify(params)}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value as Promise<T>;
  const value = invoke<T>("source_browse", { kind, params }).catch((e) => {
    kept.delete(key); // a failure is tried again next time
    throw toSourceError(e);
  });
  kept.set(key, { at: Date.now(), value });
  return value;
}

/** Browsing the music source without a search (Android). */
export const browseApi = {
  genres: () => browse<{ groups: GenreGroup[] }>("genres").then((r) => r.groups),
  genre: (id: string) => browse<GenrePage>("genre", { genre_id: id }),
  charts: (country = "ZZ") => browse<Charts>("charts", { country }),
  /** YouTube Music's popular shows, or a topic's: the shows `names` first, then shows its search words find. */
  podcasts: (topic?: { query: string; shows: string[] }) =>
    browse<{ shows: PodcastShow[] }>("podcasts", topic ? { topic: topic.query, names: topic.shows } : {}).then((r) => r.shows),
  podcast: (id: string) => browse<PlaylistPreview>("podcast", { show_id: id }),
  /** Artists by name, with their pictures (names not found are left out). */
  artists: (names: string[]) => browse<{ artists: ArtistSummary[] }>("artists", { names }).then((r) => r.artists),
  /** Forgets what was kept (tests). */
  clear: () => kept.clear(),
};

/** Podcast shows open as collections; their ids say they're shows. */
export const isPodcastId = (id: string) => id.startsWith("MPSP");

/** The device's country (for local charts), from its language setting: "en-US" -> "US". */
export function deviceCountry(): string | null {
  const region = (typeof navigator !== "undefined" ? navigator.language : "").split("-")[1];
  return region && /^[A-Za-z]{2}$/.test(region) ? region.toUpperCase() : null;
}

/** A country's name in the device's language ("ZZ": "Global"). */
export function countryName(code: string): string {
  if (code === "ZZ") return "Global";
  try {
    return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}
