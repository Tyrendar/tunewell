import { useEffect, useMemo, useState } from "react";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { ConfirmDialog, PromptDialog } from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, ChevronLeftIcon, MoreIcon, PlayIcon, PlaylistIcon, ShuffleIcon } from "../components/ui/icons";
import { TrackMenu } from "../components/ui/TrackMenu";
import { formatRelative } from "../lib/format";
import { toSourceTrack } from "../library/types";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { playlistsStore, usePlaylistsState } from "../playlists/usePlaylists";
import { duplicateEntries, type PlaylistEntry } from "../playlists/types";
import { exclusions, useExclusions } from "../recommendations/exclusions";
import { toast } from "../lib/toasts";
import { errorMessage } from "../lib/errors";
import { queue } from "../queue/useQueue";
import { platform } from "../platform";
import { DownloadButton, RemoveDownloadDialog } from "../components/playlists/DownloadButton";
import { isKept, offlineKey, useOffline } from "../cache/offline";
import { PlaylistRecommendations } from "../components/playlists/PlaylistRecommendations";
import { PlaylistToolbar, usePlaylistTools } from "../components/playlists/PlaylistTools";
import { buttonRow } from "../components/ui/buttonRow";
import { noteTone } from "../components/ui/noteTone";

/** How import origins are named on screen. */
const ORIGIN_NAMES: Record<string, string> = { spotify: "Spotify", youtube: "YouTube", tunewell: "your mixes" };

interface PlaylistViewProps {
  id: number;
  onBack: () => void;
}

export function PlaylistView({ id, onBack }: PlaylistViewProps) {
  const { detail, notice } = usePlaylistsState();
  const player = usePlayerState();
  const [selected, setSelected] = useState<string | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<"rename" | "delete" | "uncache" | "duplicates" | null>(null);
  const offlineState = useOffline();
  const excluded = useExclusions().playlists.has(id);

  useEffect(() => {
    void playlistsStore.loadDetail(id);
  }, [id]);

  const playlist = detail.id === id ? detail.playlist : null;
  const entries = playlist?.entries ?? [];
  const tracks = useMemo(() => entries.map((e) => toSourceTrack(e.track)), [entries]);
  const entryByKey = useMemo(() => new Map(entries.map((e) => [`e${e.entryId}`, e])), [entries]);
  const rows = useMemo(() => entries.map((e) => ({ key: `e${e.entryId}`, track: e.track, item: e })), [entries]);
  // Search and sort: what's listed (and played from a row) is what's shown.
  const tools = usePlaylistTools(rows);
  const shownTracks = useMemo(() => tools.visible.map((r) => toSourceTrack(r.track)), [tools.visible]);
  const shownKeys = useMemo(() => tools.visible.map((r) => r.key), [tools.visible]);
  const seedTracks = useMemo(() => entries.map((e) => ({ ...toSourceTrack(e.track), playCount: e.track.playCount })), [entries]);
  // Songs already earlier in the playlist: flagged, and removable in one go.
  const repeats = useMemo(() => duplicateEntries(entries), [entries]);
  // Phones: removing says so, with Undo (a slip of the finger shouldn't cost a song).
  const remove = (entry: PlaylistEntry) => {
    void playlistsStore.removeEntry(entry.entryId).then((removed) => {
      if (!removed || !platform.isTouch || !playlist) return;
      toast.show(`Removed from ${playlist.name}`, "info", {
        label: "Undo",
        onSelect: () =>
          void playlistsStore.restoreEntry(id, entry).catch((e) => toast.show(`Couldn't put the song back: ${errorMessage(e)}`, "error")),
      });
    });
  };
  const totalMinutes = Math.round(entries.reduce((sum, e) => sum + (e.track.durationMs ?? 0), 0) / 60_000);

  const back = (
    <button type="button" onClick={onBack} className="mb-6 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
      <ChevronLeftIcon size={16} /> Playlists
    </button>
  );

  if (detail.id === id && detail.status === "error") {
    return (
      <>
        {back}
        <EmptyState
          icon={AlertIcon}
          title="Couldn't open this playlist"
          action={
            <button
              type="button"
              onClick={() => void playlistsStore.loadDetail(id)}
              className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink"
            >
              Try again
            </button>
          }
        >
          {detail.error}
        </EmptyState>
      </>
    );
  }
  if (!playlist) {
    return (
      <>
        {back}
        <TrackListSkeleton />
      </>
    );
  }

  return (
    <>
      {back}
      <header className="mb-8 flex flex-wrap items-end gap-6">
        <PlaylistCover name={playlist.name} urls={playlist.coverUrls} coverUrl={playlist.coverUrl} className="w-40 rounded-xl shadow-2xl shadow-black/40" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-xs font-medium text-muted">Playlist</p>
          <h1 className="mt-1 truncate font-display text-4xl font-semibold tracking-tight lg:text-5xl">{playlist.name}</h1>
          {playlist.description && <p className="mt-2 line-clamp-2 max-w-2xl text-sm text-muted">{playlist.description}</p>}
          <p className="mt-2 text-sm text-muted">
            {playlist.trackCount} {playlist.trackCount === 1 ? "song" : "songs"}
            {totalMinutes > 0 && `, ${totalMinutes} min`}
            {playlist.originSource && playlist.importedAt && (
              <span title={playlist.originId ?? undefined}>
                {`, imported from ${ORIGIN_NAMES[playlist.originSource] ?? playlist.originSource} ${formatRelative(playlist.importedAt)}`}
              </span>
            )}
          </p>
          {excluded && <p className="mt-1 text-sm text-muted">Excluded from your taste profile: its songs don't shape your recommendations.</p>}
          {repeats.size > 0 && (
            <p className={`mt-1 text-sm ${noteTone}`}>
              {platform.isTouch && <AlertIcon size={14} aria-hidden="true" className="mr-1.5 inline-block align-[-2px] text-danger" />}
              {repeats.size === 1 ? "1 song is in here twice" : `${repeats.size} songs repeat an earlier one`} ·{" "}
              <button type="button" onClick={() => setDialog("duplicates")} className="underline hover:text-text">
                Remove duplicates
              </button>
            </p>
          )}
          <div className={`mt-5 ${buttonRow} items-center gap-3`}>
            <button
              type="button"
              disabled={shownTracks.length === 0}
              onClick={() => {
                queue.playAll(shownTracks, { shuffle: false });
                void playlistsStore.markPlayed(id);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink
                transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 disabled:hover:scale-100"
            >
              <PlayIcon size={16} /> Play
            </button>
            <button
              type="button"
              disabled={shownTracks.length === 0}
              onClick={() => {
                queue.playAll(shownTracks, { shuffle: true });
                void playlistsStore.markPlayed(id);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
            >
              <ShuffleIcon size={16} /> Shuffle
            </button>
            {platform.hasOfflineDownloads && tracks.length > 0 && (
              <DownloadButton
                collection={id}
                name={playlist.name}
                tracks={tracks}
                // In-use playlists keep their songs when the cache is cleaned up.
                onStart={() => void playlistsStore.markPlayed(id)}
              />
            )}
            <button
              type="button"
              aria-label="Playlist options"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setMenuAt({ x: box.left, y: box.bottom + 4 });
              }}
              className="rounded-full p-2 text-muted hover:bg-raised hover:text-text"
            >
              <MoreIcon size={18} />
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div role="alert" className="mb-4 flex items-center justify-between rounded-lg border border-line px-4 py-2 text-sm">
          <span className="text-danger">{notice}</span>
          <button type="button" onClick={playlistsStore.dismissNotice} className="text-muted hover:text-text">
            Dismiss
          </button>
        </div>
      )}

      {tracks.length === 0 ? (
        <EmptyState icon={PlaylistIcon} title="This playlist is empty">
          Find songs in Search and use their ⋯ menu to add them here.
        </EmptyState>
      ) : (
        <>
          <PlaylistToolbar label={playlist.name} query={tools.query} onQuery={tools.setQuery} sort={tools.sort} onSort={tools.setSort} />
          {!platform.isTouch && tools.canReorder && (
            <p className="mb-3 text-xs text-muted">Drag songs to reorder them, or select one and press Alt+↑/↓.</p>
          )}
          {shownTracks.length === 0 && <p className="py-6 text-sm text-muted">No songs in this playlist match “{tools.query.trim()}”.</p>}
          <TrackList
            label={playlist.name}
            tracks={shownTracks}
            keys={shownKeys}
            // Reordering only in the playlist's own order, with every song listed.
            onMove={tools.canReorder ? (key, to) => void playlistsStore.moveEntry(entryByKey.get(key)!.entryId, to) : undefined}
            extras={[{ header: "Added", render: (_, i) => formatRelative(tools.visible[i].item.addedAt) }]}
            badge={(_, i) => (repeats.has(tools.visible[i].item.entryId) ? "Duplicate" : null)}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => {
              queue.playAll(shownTracks, { start: i });
              void playlistsStore.markPlayed(id);
            }}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={detail.status === "loading"}
            menuActions={(t, i) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
              { label: "Remove from this playlist", onSelect: () => remove(tools.visible[i].item) },
            ]}
          />
        </>
      )}

      <PlaylistRecommendations
        listKey={`playlist:${id}`}
        tracks={seedTracks}
        addTo={playlist.name}
        onAdd={(track) => playlistsStore.addTrack(id, track)}
      />

      {menuAt && (
        <TrackMenu
          at={menuAt}
          label="Playlist options"
          title={playlist.name}
          onClose={() => setMenuAt(null)}
          actions={[
            { label: "Rename", onSelect: () => setDialog("rename") },
            ...(repeats.size > 0 ? [{ label: "Remove duplicates", onSelect: () => setDialog("duplicates" as const) }] : []),
            ...(isKept(offlineState.kept, id) || tracks.some((t) => offlineState.downloaded.has(offlineKey(t)))
              ? [{ label: platform.hasOfflineDownloads ? "Remove download" : "Remove from cache", onSelect: () => setDialog("uncache" as const) }]
              : []),
            {
              label: excluded ? "Include in taste profile" : "Exclude from taste profile",
              onSelect: () =>
                void exclusions.setPlaylist(id, !excluded).then(
                  () => toast.show(excluded ? `${playlist.name} counts for recommendations again` : `${playlist.name} won't shape your recommendations`),
                  (e) => toast.show(`Couldn't change your taste profile: ${errorMessage(e)}`, "error"),
                ),
            },
            { label: "Delete playlist", onSelect: () => setDialog("delete") },
          ]}
        />
      )}
      {dialog === "rename" && (
        <PromptDialog
          title="Rename playlist"
          label="Name"
          initialValue={playlist.name}
          confirmLabel="Save"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => void (await playlistsStore.rename(id, name))}
        />
      )}
      {dialog === "duplicates" && (
        <ConfirmDialog
          title="Remove duplicates?"
          message={`${repeats.size === 1 ? "The second copy" : `${repeats.size} repeated copies`} will be removed from "${playlist.name}". The first of each song stays where it is.`}
          confirmLabel="Remove duplicates"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            playlistsStore.removeDuplicates(id).then(
              (n) => toast.show(n === 1 ? "Removed 1 duplicate" : `Removed ${n} duplicates`),
              (e) => toast.show(`Couldn't remove the duplicates: ${errorMessage(e)}`, "error"),
            );
          }}
        />
      )}
      {dialog === "uncache" && <RemoveDownloadDialog collection={id} name={playlist.name} onClose={() => setDialog(null)} />}
      {dialog === "delete" && (
        <ConfirmDialog
          title="Delete playlist?"
          message={`"${playlist.name}" will be deleted. The songs stay in your library and favorites.`}
          confirmLabel="Delete"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            void playlistsStore.delete(id);
            onBack();
          }}
        />
      )}
    </>
  );
}
