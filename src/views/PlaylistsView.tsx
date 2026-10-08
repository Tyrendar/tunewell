import { useEffect, useState } from "react";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { PromptDialog } from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, DownloadIcon, PlaylistIcon, PlusIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import type { ViewProps } from "../navigation";
import { playlistsStore, usePlaylistsState } from "../playlists/usePlaylists";
import { platform } from "../platform";
import { PlaylistView } from "./PlaylistView";

export function PlaylistsView({ playlistId, onNavigate }: ViewProps) {
  if (playlistId !== undefined) {
    return <PlaylistView id={playlistId} onBack={() => onNavigate("playlists")} />;
  }
  return (
    <PlaylistGrid
      onOpen={(id) => onNavigate("playlists", id)}
      onImport={() => onNavigate("import")}
      onImportYouTube={() => onNavigate("import-youtube")}
    />
  );
}

function PlaylistGrid({ onOpen, onImport, onImportYouTube }: { onOpen: (id: number) => void; onImport: () => void; onImportYouTube: () => void }) {
  const { list } = usePlaylistsState();
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    void playlistsStore.loadList();
  }, []);

  return (
    <>
      <PageHeader title="Playlists">
        <div className="flex flex-wrap gap-2">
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
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="inline-flex items-center gap-2 rounded-full bg-brass px-4 py-2 text-sm font-semibold text-brass-ink
            transition-transform hover:scale-105 active:scale-95"
        >
          <PlusIcon size={16} /> Create playlist
        </button>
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
      ) : list.playlists.length === 0 && list.status === "ready" ? (
        <EmptyState icon={PlaylistIcon} title="No playlists yet">
          Create one, or add a song to a new playlist from its ⋯ menu.
        </EmptyState>
      ) : (
        // Phones: two covers per row (170px columns would leave room for only one).
        <ul className={platform.isTouch ? "grid grid-cols-2 gap-3" : "grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-5"}>
          {list.playlists.map((p) => (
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
                </p>
              </button>
            </li>
          ))}
        </ul>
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
