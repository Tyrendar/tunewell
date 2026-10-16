import { useMemo, useState } from "react";
import { offlineKey, useOffline } from "../../cache/offline";
import type { LibraryTrack } from "../../library/types";
import { platform } from "../../platform";
import { SearchIcon } from "../ui/icons";
import { SelectBox } from "../settings/controls";

/** How a playlist's songs are listed. "custom": the playlist's own order. */
export type PlaylistSort = "custom" | "most_played" | "recently_played" | "downloaded" | "not_downloaded" | "title";

const SORTS: readonly (readonly [PlaylistSort, string])[] = [
  ["custom", "Custom order"],
  ["most_played", "Most listened"],
  ["recently_played", "Recently played"],
  ...(platform.hasOfflineDownloads
    ? ([
        ["downloaded", "Downloaded first"],
        ["not_downloaded", "Not downloaded first"],
      ] as const)
    : []),
  ["title", "Title"],
];

/** A row of a playlist (or of Favorites): the song and anything the view needs alongside it. */
export interface PlaylistRow<T> {
  key: string;
  track: LibraryTrack;
  item: T;
}

const text = (t: LibraryTrack) => `${t.title} ${t.artistName ?? ""} ${t.albumTitle ?? ""}`.toLocaleLowerCase();
const byTitle = (a: LibraryTrack, b: LibraryTrack) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" });

/** The rows to show: those matching every word of `query` (title, artist, album), sorted. */
export function arrangeRows<T>(rows: PlaylistRow<T>[], query: string, sort: PlaylistSort, downloaded: ReadonlySet<string>): PlaylistRow<T>[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matching = words.length === 0 ? rows : rows.filter((r) => words.every((w) => text(r.track).includes(w)));
  const isDownloaded = (r: PlaylistRow<T>) => downloaded.has(offlineKey(r.track));
  const sorted = [...matching];
  switch (sort) {
    case "most_played":
      sorted.sort((a, b) => b.track.playCount - a.track.playCount || (b.track.lastPlayedAt ?? 0) - (a.track.lastPlayedAt ?? 0));
      break;
    case "recently_played":
      sorted.sort((a, b) => (b.track.lastPlayedAt ?? 0) - (a.track.lastPlayedAt ?? 0));
      break;
    case "downloaded":
    case "not_downloaded": {
      const first = sort === "downloaded";
      // Array.sort is stable: within each group the playlist's own order stays.
      sorted.sort((a, b) => Number(isDownloaded(b) === first) - Number(isDownloaded(a) === first));
      break;
    }
    case "title":
      sorted.sort((a, b) => byTitle(a.track, b.track));
      break;
  }
  return sorted;
}

/**
 * Search and sort for a playlist page. `rows` are in the playlist's own order; the result
 * is what to show. Reordering by dragging only makes sense in the playlist's own order,
 * unfiltered (`canReorder`).
 */
export function usePlaylistTools<T>(rows: PlaylistRow<T>[]) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PlaylistSort>("custom");
  const { downloaded } = useOffline();

  const visible = useMemo(() => arrangeRows(rows, query, sort, downloaded), [rows, query, sort, downloaded]);

  return {
    query,
    setQuery,
    sort,
    setSort,
    visible,
    filtered: query.trim() !== "",
    canReorder: sort === "custom" && query.trim() === "",
  };
}

interface PlaylistToolbarProps {
  query: string;
  onQuery: (query: string) => void;
  sort: PlaylistSort;
  onSort: (sort: PlaylistSort) => void;
  /** Name of the list, for the search field's accessible name. */
  label: string;
}

/** Find in the playlist, and sort it. */
export function PlaylistToolbar({ query, onQuery, sort, onSort, label }: PlaylistToolbarProps) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <label className="relative min-w-0 flex-1 basis-52">
        <span className="sr-only">Search in {label}</span>
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted">
          <SearchIcon size={16} />
        </span>
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search in playlist"
          className="w-full rounded-full border border-line bg-raised py-2 pl-9 pr-4 text-sm placeholder:text-muted focus:border-brass focus:outline-none"
        />
      </label>
      <SelectBox label="Sort by" value={sort} options={SORTS} onChange={onSort} />
    </div>
  );
}
