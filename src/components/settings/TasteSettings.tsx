import { useEffect } from "react";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { toSourceTrack } from "../../library/types";
import { playlistsStore, usePlaylistsState } from "../../playlists/usePlaylists";
import { exclusions, useExclusions } from "../../recommendations/exclusions";

/** Settings > Recommendations: what's left out of the taste profile, each with a way back in. */
export function TasteSettings() {
  const state = useExclusions();
  const { list } = usePlaylistsState();
  useEffect(() => {
    if (list.status === "idle") void playlistsStore.loadList();
  }, [list.status]);

  const undo = (work: Promise<void>, name: string) =>
    void work.then(
      () => toast.show(`${name} counts for recommendations again`),
      (e) => toast.show(`Couldn't change your taste profile: ${errorMessage(e)}`, "error"),
    );
  const playlists = list.playlists.filter((p) => state.playlists.has(p.id));
  const empty = playlists.length === 0 && state.list.length === 0;

  return (
    <div className="rounded-xl border border-line">
      <p className="px-4 py-3 text-sm text-muted">
        Songs and playlists left out of your taste profile don't shape your recommendations, and nothing like them is
        recommended. Leave one out from its ⋯ menu.
      </p>
      {empty && <p className="border-t border-line px-4 py-3 text-sm text-muted">Nothing is left out.</p>}
      {!empty && (
        <ul aria-label="Left out of your taste profile" className="divide-y divide-line border-t border-line">
          {playlists.map((p) => (
            <Row key={`p${p.id}`} title={p.name} detail="Playlist" onInclude={() => undo(exclusions.setPlaylist(p.id, false), p.name)} />
          ))}
          {state.list.map((t) => (
            <Row
              key={`t${t.id}`}
              title={t.title}
              detail={t.artistName ?? "Song"}
              onInclude={() => undo(exclusions.setTrack(toSourceTrack(t), false), `"${t.title}"`)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ title, detail, onInclude }: { title: string; detail: string; onInclude: () => void }) {
  return (
    <li className="flex items-center justify-between gap-4 px-4 py-2.5">
      <span className="min-w-0">
        <span className="block truncate text-sm">{title}</span>
        <span className="block truncate text-xs text-muted">{detail}</span>
      </span>
      <button
        type="button"
        onClick={onInclude}
        aria-label={`Include ${title} again`}
        className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:border-brass"
      >
        Include again
      </button>
    </li>
  );
}
