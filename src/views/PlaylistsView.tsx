import { useEffect, useMemo, useState } from "react";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { PromptDialog } from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, DownloadIcon, HeartIcon, PlusIcon, SearchIcon, SparkleIcon } from "../components/ui/icons";
import { noteTone } from "../components/ui/noteTone";
import { PageHeader } from "../components/ui/PageHeader";
import type { ViewProps } from "../navigation";
import { playlistsStore, usePlaylistsState } from "../playlists/usePlaylists";
import { platform } from "../platform";
import { useFavoritesState } from "../favorites/useFavorites";
import { favoritesCoverUrls } from "./FavoritesView";
import { PlaylistView } from "./PlaylistView";

export function PlaylistsView({ playlistId, onNavigate }: ViewProps) {
  if (playlistId !== undefined) {
    return <PlaylistView id={playlistId} onBack={() => onNavigate("playlists")} />;
  }
  return (
    <PlaylistGrid
      onOpen={(id) => onNavigate("playlists", id)}
      onOpenFavorites={() => onNavigate("favorites")}
      onImport={() => onNavigate("import")}
      onImportYouTube={() => onNavigate("import-youtube")}
      onMake={platform.isAndroid ? () => onNavigate("maker") : undefined}
    />
  );
}

interface PlaylistGridProps {
  onOpen: (id: number) => void;
  onOpenFavorites: () => void;
  onImport: () => void;
  onImportYouTube: () => void;
  /** Android: make a playlist from artists you pick. */
  onMake?: () => void;
}

function PlaylistGrid({ onOpen, onOpenFavorites, onImport, onImportYouTube, onMake }: PlaylistGridProps) {
  const { list } = usePlaylistsState();
  const favorites = useFavoritesState();
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (name: string) => words.every((w) => name.toLocaleLowerCase().includes(w));
  const shown = list.playlists.filter((p) => matches(p.name));
  const favoriteCovers = useMemo(() => favoritesCoverUrls(favorites.tracks), [favorites.tracks]);

  useEffect(() => {
    void playlistsStore.loadList();
  }, []);

  const create = (
    <button
      type="button"
      onClick={() => setCreating(true)}
      className="inline-flex items-center gap-2 rounded-full bg-brass px-4 py-2 text-sm font-semibold text-brass-ink
        transition-transform hover:scale-105 active:scale-95"
    >
      <PlusIcon size={16} /> Create playlist
    </button>
  );

  return (
    <>
      <PageHeader title="Playlists">
        <div className={platform.isTouch ? "contents" : "flex flex-wrap gap-2"}>
        {/* Phones: the row scrolls sideways, so the main action comes first, where it's always seen. */}
        {platform.isTouch && create}
        {onMake && (
          <button
            type="button"
            onClick={onMake}
            className="inline-flex items-center gap-2 rounded-full bg-raised px-4 py-2 text-sm font-medium hover:bg-line"
          >
            <SparkleIcon size={16} /> Make from artists
          </button>
        )}
        <button
          type="button"
          onClick={onImport}
          className="inline-flex items-center gap-2 rounded-full bg-raised px-4 py-2 text-sm font-medium hover:bg-line"
        >
          <DownloadIcon size={16} /> Import from Spotify
        </button>
        <button
          type="button"
          onClick={onImportYouTube}
          className="inline-flex items-center gap-2 rounded-full bg-raised px-4 py-2 text-sm font-medium hover:bg-line"
        >
          <PlusIcon size={16} /> Add YouTube playlist
        </button>
        {!platform.isTouch && create}
        </div>
      </PageHeader>

      {list.status === "error" ? (
        <EmptyState
          icon={AlertIcon}
          title="Couldn't load your playlists"
          action={
            <button
              type="button"
              onClick={() => void playlistsStore.loadList()}
              className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink"
            >
              Try again
            </button>
          }
        >
          {list.error}
        </EmptyState>
      ) : (
        <>
          {list.playlists.length > 0 && (
            <label className="relative mb-5 block max-w-md">
              <span className="sr-only">Search playlists</span>
              <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted">
                <SearchIcon size={16} />
              </span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search playlists"
                className="w-full rounded-full border border-line bg-raised py-2 pl-9 pr-4 text-sm placeholder:text-muted focus:border-brass focus:outline-none"
              />
            </label>
          )}
          {/* Phones: two covers per row (170px columns would leave room for only one). */}
          <ul className={platform.isTouch ? "grid grid-cols-2 gap-3" : "grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-5"}>
            {/* Favorites first, like a playlist (it opens the Favorites page). */}
            {matches("Favorites") && (
              <li>
                <button
                  type="button"
                  onClick={onOpenFavorites}
                  className="group w-full rounded-xl p-2 text-left transition-colors hover:bg-raised"
                >
                  {favoriteCovers.length > 0 ? (
                    <PlaylistCover name="Favorites" urls={favoriteCovers} className="w-full rounded-lg shadow-lg shadow-black/30" />
                  ) : (
                    <div aria-hidden="true" className="flex aspect-square w-full items-center justify-center rounded-lg bg-brass text-brass-ink shadow-lg shadow-black/30">
                      <HeartIcon size={48} />
                    </div>
                  )}
                  <p className="mt-3 truncate text-sm font-medium">Favorites</p>
                  <p className="text-xs text-muted">
                    {favorites.tracks.length} {favorites.tracks.length === 1 ? "song" : "songs"}
                  </p>
                </button>
              </li>
            )}
            {shown.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => onOpen(p.id)}
                  className="group w-full rounded-xl p-2 text-left transition-colors hover:bg-raised"
                >
                  <PlaylistCover name={p.name} urls={p.coverUrls} coverUrl={p.coverUrl} className="w-full rounded-lg shadow-lg shadow-black/30" />
                  <p className="mt-3 truncate text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted">
                    {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                    {!!p.duplicates && <span className={noteTone}>{` · ${p.duplicates} ${p.duplicates === 1 ? "duplicate" : "duplicates"}`}</span>}
                  </p>
                </button>
              </li>
            ))}
          </ul>
          {list.playlists.length === 0 && list.status === "ready" && (
            <p className="mt-6 text-sm text-muted">No playlists yet. Create one, or add a song to a new playlist from its ⋯ menu.</p>
          )}
          {list.playlists.length > 0 && shown.length === 0 && !matches("Favorites") && (
            <p className="mt-6 text-sm text-muted">No playlists match “{query.trim()}”.</p>
          )}
        </>
      )}

      {creating && (
        <PromptDialog
          title="New playlist"
          label="Name"
          confirmLabel="Create"
          onClose={() => setCreating(false)}
          onSubmit={async (name) => {
            const created = await playlistsStore.create(name);
            onOpen(created.id);
          }}
        />
      )}
    </>
  );
}
