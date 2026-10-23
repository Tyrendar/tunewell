import { useEffect, useState } from "react";
import { toast } from "../../lib/toasts";
import { addToPlaylist, playlistsStore, useAddToPlaylistTrack, usePlaylistsState } from "../../playlists/usePlaylists";
import { playlistsApi } from "../../playlists/playlistsApi";
import type { Holding } from "../../playlists/types";
import type { SourceTrack } from "../../sources";
import { ConfirmDialog, Dialog, PromptDialog } from "../ui/Dialog";
import { PlusIcon } from "../ui/icons";
import { noteTone } from "../ui/noteTone";
import { PlaylistCover } from "./PlaylistCover";
import { errorMessage } from "../../lib/errors";

/** "Fun" / "Fun and Gym" / "Fun, Gym and Chill". */
function names(list: string[]): string {
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** Which playlists already have the song; looked up when the dialog opens (null until known). */
function useHoldings(track: SourceTrack | null): Holding[] | null {
  const key = track ? `${track.source}:${track.sourceId}` : "";
  const [found, setFound] = useState<{ key: string; holdings: Holding[] } | null>(null);
  useEffect(() => {
    if (!track) return;
    let cancelled = false;
    playlistsApi.containing(track).then(
      (holdings) => !cancelled && setFound({ key, holdings }),
      // Not knowing only means no warning: adding still works.
      () => !cancelled && setFound({ key, holdings: [] }),
    );
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names the song
  return found?.key === key ? found.holdings : null;
}

/**
 * "Add to playlist": pick a playlist or create one. Playlists that already have the song say
 * so, and adding it to one of those again asks first. Rendered once by the app.
 */
export function AddToPlaylistDialog() {
  const track = useAddToPlaylistTrack();
  const { list } = usePlaylistsState();
  const [creating, setCreating] = useState(false);
  const [again, setAgain] = useState<Holding | null>(null);
  const holdings = useHoldings(track);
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

  const pick = async (playlistId: number, name: string) => {
    // Picked before the lookup answered: ask now.
    const known = holdings ?? (await playlistsApi.containing(track).catch(() => []));
    const held = known.find((h) => h.playlistId === playlistId);
    if (held) setAgain(held);
    else void add(playlistId, name);
  };

  if (again) {
    return (
      <ConfirmDialog
        title="Already in this playlist"
        message={`"${track.title}" is already in ${again.name}${again.times > 1 ? ` (${again.times} times)` : ""}. Add it again?`}
        confirmLabel="Add anyway"
        tone="normal"
        onClose={() => {
          setAgain(null);
          addToPlaylist.close();
        }}
        onConfirm={() => void add(again.playlistId, again.name)}
      />
    );
  }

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

  const holding = new Map((holdings ?? []).map((h) => [h.playlistId, h]));
  return (
    <Dialog title={`Add "${track.title}" to…`} onClose={addToPlaylist.close}>
      {holdings && holdings.length > 0 && (
        <p role="status" className={`mb-3 text-sm ${noteTone}`}>
          Already in {names(holdings.map((h) => h.name))}.
        </p>
      )}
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
        {list.playlists.map((p) => {
          const held = holding.get(p.id);
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => void pick(p.id, p.name)}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised"
              >
                <PlaylistCover name={p.name} urls={p.coverUrls} coverUrl={p.coverUrl} className="w-10 rounded" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-muted">
                    {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                    {held && <span className={noteTone}>{held.times > 1 ? ` · has it ${held.times} times` : " · has it already"}</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
