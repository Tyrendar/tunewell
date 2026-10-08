import { useState } from "react";
import { toast } from "../../lib/toasts";
import { addToPlaylist, playlistsStore, useAddToPlaylistTrack, usePlaylistsState } from "../../playlists/usePlaylists";
import { Dialog, PromptDialog } from "../ui/Dialog";
import { PlusIcon } from "../ui/icons";
import { PlaylistCover } from "./PlaylistCover";
import { errorMessage } from "../../lib/errors";

/** "Add to playlist": pick a playlist or create one. Rendered once by the app. */
export function AddToPlaylistDialog() {
  const track = useAddToPlaylistTrack();
  const { list } = usePlaylistsState();
  const [creating, setCreating] = useState(false);
  if (!track) return null;

  const add = async (playlistId: number, name: string) => {
    addToPlaylist.close();
    try {
      await playlistsStore.addTrack(playlistId, track);
      toast.show(`Added to ${name}`);
    } catch (e) {
      toast.show(`Couldn't add to ${name}: ${errorMessage(e)}`, "error");
    }
  };

  if (creating) {
    return (
      <PromptDialog
        title="New playlist"
        label="Name"
        confirmLabel="Create and add"
        onClose={() => {
          setCreating(false);
          addToPlaylist.close();
        }}
        onSubmit={async (name) => {
          const created = await playlistsStore.create(name);
          setCreating(false);
          await add(created.id, created.name);
        }}
      />
    );
  }

  return (
    <Dialog title={`Add "${track.title}" to…`} onClose={addToPlaylist.close}>
      <ul className="-mx-2 max-h-80 overflow-y-auto">
        <li>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-raised"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded bg-raised text-muted">
              <PlusIcon size={18} />
            </span>
            New playlist
          </button>
        </li>
        {list.status === "loading" && list.playlists.length === 0 && (
          <li className="px-2 py-3 text-sm text-muted">Loading playlists…</li>
        )}
        {list.status === "error" && <li className="px-2 py-3 text-sm text-danger">{list.error}</li>}
        {list.playlists.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => void add(p.id, p.name)}
              className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised"
            >
              <PlaylistCover name={p.name} urls={p.coverUrls} coverUrl={p.coverUrl} className="w-10 rounded" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{p.name}</span>
                <span className="block text-xs text-muted">
                  {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
