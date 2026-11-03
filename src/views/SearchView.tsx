import { recordIntent } from "../recommendations/intents";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Shelf } from "../components/home/Shelves";
import { AlbumTile, ArtistTile, ChannelTile, PlaylistTile } from "../components/search/ResultTiles";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, SearchIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import type { SearchFilter } from "../search/searchStore";
import { searchStore, useSearchState } from "../search/useSearch";
import type { SourceError } from "../sources";
import { buttonRow } from "../components/ui/buttonRow";
import { platform } from "../platform";
import { BrowseHome } from "../components/browse/BrowseHome";

export function SearchView() {
  const s = useSearchState();
  const player = usePlayerState();
  const currentId = player.track?.sourceId ?? null;
  const listRef = useRef<HTMLDivElement>(null);
  const loading = s.status === "loading";
  const hasResults = s.results.length > 0;
  const counts: Record<SearchFilter, number> = {
    all: s.results.length + s.more.artists.length + s.more.albums.length + s.more.playlists.length + s.more.channels.length,
    songs: s.results.length,
    artists: s.more.artists.length,
    albums: s.more.albums.length,
    playlists: s.more.playlists.length,
    channels: s.more.channels.length,
  };
  const shown = counts[s.filter];
  const songsVisible = hasResults && (s.filter === "all" || s.filter === "songs");

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") void searchStore.submit();
    if (e.key === "ArrowDown" && songsVisible) {
      e.preventDefault();
      // preventScroll: keep the search box in view; the list scrolls its own selection into view.
      listRef.current?.focus({ preventScroll: true }); // the list selects its first row on focus
    }
  };

  return (
    <>
      <PageHeader title="Search" />
      <div className="relative mb-8 max-w-xl">
        <label>
          <span className="sr-only">Search songs, artists, albums, playlists and channels</span>
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted">
            <SearchIcon size={18} />
          </span>
          <input
            type="search"
            autoFocus
            spellCheck={false}
            value={s.query}
            placeholder="Songs, artists, channels or a YouTube link"
            onChange={(e) => searchStore.setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            className="w-full rounded-full border border-line bg-raised py-3 pl-11 pr-4 text-sm
              placeholder:text-muted focus:border-brass focus:outline-none"
          />
        </label>
        {/* Thin progress line under the box while a search runs. */}
        <div
          aria-hidden="true"
          className={`absolute inset-x-6 -bottom-2 h-0.5 rounded-full transition-opacity
            ${loading ? "progress-indeterminate bg-line opacity-100" : "opacity-0"}`}
        />
      </div>

      {s.status !== "idle" && <FilterTabs value={s.filter} />}

      <p className="sr-only" aria-live="polite">
        {loading ? "Searching" : s.status === "success" ? `${shown} results` : ""}
      </p>

      {s.status === "idle" && platform.isAndroid && <BrowseHome />}

      {s.status === "idle" && !platform.isAndroid && (
        <EmptyState icon={SearchIcon} title="Search for music">
          Find songs, artists, albums, playlists and channels (podcasts, audiobooks, video essays), or paste a YouTube link.
        </EmptyState>
      )}

      {loading && counts.all === 0 && <TrackListSkeleton />}

      {s.status === "error" && s.error && <SearchError error={s.error} />}

      {s.status === "success" && shown === 0 && (
        <EmptyState icon={SearchIcon} title={`No ${s.filter === "all" ? "results" : s.filter} found for "${s.resultsQuery}"`}>
          {s.filter === "all" ? "Check the spelling, or try fewer or different words." : "Try All, or different words."}
        </EmptyState>
      )}

      {s.status !== "error" && shown > 0 && (
        <div id="search-results" role="tabpanel" aria-label={FILTER_LABELS[s.filter]} className="space-y-10">
          {songsVisible && (
            <section aria-label="Songs">
              <div className="mb-4 flex items-baseline justify-between gap-4">
                <h2 className="font-display text-xl font-medium">Songs</h2>
                {s.filter === "all" && s.results.length > ALL_SONGS ? (
                  <SeeAll filter="songs" />
                ) : (
                  !platform.isTouch && <p className="text-xs text-muted">Double-click or press Enter to play</p>
                )}
              </div>
              <TrackList
                listRef={listRef}
                label="Search results"
                tracks={s.filter === "all" ? s.results.slice(0, ALL_SONGS) : s.results}
                selectedId={s.selectedId}
                onSelect={searchStore.select}
                onActivate={(track) => {
                  searchStore.select(track.sourceId);
                  recordIntent(track, "search_play"); // you looked for it: a strong sign (Android)
                  queue.playNow(track);
                }}
                menuActions={(track) => [
                  { label: "Play now", onSelect: () => (recordIntent(track, "search_play"), queue.playNow(track)) },
                  { label: "Play next", onSelect: () => queue.playNext(track) },
                  { label: "Add to queue", onSelect: () => queue.addToQueue(track) },
                ]}
                currentId={currentId}
                playing={player.status === "playing"}
                onTogglePlay={() => void playerActions.togglePlay()}
                stale={loading}
              />
            </section>
          )}
          <Kind filter="artists" current={s.filter} title="Artists" count={counts.artists}>
            {(n) => s.more.artists.slice(0, n).map((a) => <ArtistTile key={a.id} artist={a} />)}
          </Kind>
          <Kind filter="playlists" current={s.filter} title="Playlists" count={counts.playlists}>
            {(n) => s.more.playlists.slice(0, n).map((p) => <PlaylistTile key={p.id} playlist={p} />)}
          </Kind>
          <Kind filter="albums" current={s.filter} title="Albums" count={counts.albums}>
            {(n) => s.more.albums.slice(0, n).map((a) => <AlbumTile key={a.id} album={a} />)}
          </Kind>
          <Kind filter="channels" current={s.filter} title="Channels" count={counts.channels}>
            {(n) => s.more.channels.slice(0, n).map((c) => <ChannelTile key={c.id} channel={c} />)}
          </Kind>
        </div>
      )}
    </>
  );
}

/** Songs shown under "All" (the rest under "Songs"). */
const ALL_SONGS = 5;
/** Tiles per kind under "All". */
const ALL_TILES = 6;
const FILTERS: SearchFilter[] = ["all", "songs", "artists", "albums", "playlists", "channels"];
const FILTER_LABELS: Record<SearchFilter, string> = {
  all: "All",
  songs: "Songs",
  artists: "Artists",
  albums: "Albums",
  playlists: "Playlists",
  channels: "Channels",
};

/** All / Songs / Artists / Albums / Playlists. Arrow keys move between them (a tab list). */
function FilterTabs({ value }: { value: SearchFilter }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = FILTERS.indexOf(value);
    const next = e.key === "ArrowRight" ? FILTERS[(i + 1) % FILTERS.length] : e.key === "ArrowLeft" ? FILTERS[(i - 1 + FILTERS.length) % FILTERS.length] : null;
    if (!next) return;
    e.preventDefault();
    searchStore.setFilter(next);
    (e.currentTarget.querySelector(`[data-filter="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div role="tablist" aria-label="Show" className={`mb-6 ${buttonRow} gap-2`} onKeyDown={onKeyDown}>
      {FILTERS.map((f) => (
        <button
          key={f}
          type="button"
          role="tab"
          data-filter={f}
          aria-selected={value === f}
          aria-controls="search-results"
          tabIndex={value === f ? 0 : -1}
          onClick={() => searchStore.setFilter(f)}
          className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors
            ${value === f ? "bg-text text-ink" : "bg-raised text-muted hover:bg-line hover:text-text"}`}
        >
          {FILTER_LABELS[f]}
        </button>
      ))}
    </div>
  );
}

function SeeAll({ filter }: { filter: SearchFilter }) {
  return (
    <button type="button" onClick={() => searchStore.setFilter(filter)} className="text-sm text-muted hover:text-text">
      See all
    </button>
  );
}

/** One kind of result: a row of tiles under "All", a grid under its own filter. */
function Kind({ filter, current, title, count, children }: {
  filter: SearchFilter; current: SearchFilter; title: string; count: number; children: (n: number) => ReactNode;
}) {
  if (count === 0 || (current !== "all" && current !== filter)) return null;
  if (current === "all") {
    return (
      <Shelf title={title} action={count > ALL_TILES ? <SeeAll filter={filter} /> : undefined}>
        {children(ALL_TILES)}
      </Shelf>
    );
  }
  return (
    <section aria-label={title}>
      <ul className="-mx-2 grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2 [&>li]:w-auto">{children(count)}</ul>
    </section>
  );
}

function SearchError({ error }: { error: SourceError }) {
  const { title, detail, retry } = describeError(error);
  return (
    <EmptyState
      icon={AlertIcon}
      title={title}
      action={
        retry && (
          <button
            type="button"
            onClick={() => void searchStore.retry()}
            className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink hover:scale-105 active:scale-95"
          >
            Try again
          </button>
        )
      }
    >
      {detail}
    </EmptyState>
  );
}

/** Error codes -> what to tell the user. Setup problems show the source's message, since it says what to run. */
function describeError(error: SourceError): { title: string; detail: string; retry: boolean } {
  switch (error.code) {
    case "network":
      return { title: "Can't reach the music service", detail: "Check your internet connection.", retry: true };
    case "timeout":
      return { title: "Search is taking too long", detail: "The music service didn't answer in time.", retry: true };
    case "unavailable":
      return { title: "Search isn't available", detail: error.message, retry: true };
    default:
      return { title: "Search failed", detail: error.message, retry: true };
  }
}
