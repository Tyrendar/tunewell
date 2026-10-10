import { useEffect, useMemo, useState } from "react";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { ConfirmDialog, PromptDialog } from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, ChevronLeftIcon, DownloadedIcon, DownloadIcon, MoreIcon, PlayIcon, PlaylistIcon, ShuffleIcon } from "../components/ui/icons";
import { TrackMenu } from "../components/ui/TrackMenu";
import { formatRelative } from "../lib/format";
import { toSourceTrack } from "../library/types";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { playlistsStore, usePlaylistsState } from "../playlists/usePlaylists";
import { queue } from "../queue/useQueue";
import { platform } from "../platform";
import { offline, offlineKey, useOffline } from "../cache/offline";
import { toast } from "../lib/toasts";
import { errorMessage } from "../lib/errors";
import type { SourceTrack } from "../sources";

/** How import origins are named on screen. */
const ORIGIN_NAMES: Record<string, string> = { spotify: "Spotify", youtube: "YouTube" };

interface PlaylistViewProps {
  id: number;
  onBack: () => void;
}

export function PlaylistView({ id, onBack }: PlaylistViewProps) {
  const { detail, notice } = usePlaylistsState();
  const player = usePlayerState();
  const [selected, setSelected] = useState<string | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);

  useEffect(() => {
    void playlistsStore.loadDetail(id);
  }, [id]);

  const playlist = detail.id === id ? detail.playlist : null;
  const entries = playlist?.entries ?? [];
  const tracks = useMemo(() => entries.map((e) => toSourceTrack(e.track)), [entries]);
  const keys = useMemo(() => entries.map((e) => `e${e.entryId}`), [entries]);
  const entryByKey = useMemo(() => new Map(entries.map((e) => [`e${e.entryId}`, e])), [entries]);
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
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => {
                queue.playAll(tracks, { shuffle: false });
                void playlistsStore.markPlayed(id);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink
                transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 disabled:hover:scale-100"
            >
              <PlayIcon size={16} /> Play
            </button>
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => {
                queue.playAll(tracks, { shuffle: true });
                void playlistsStore.markPlayed(id);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
            >
              <ShuffleIcon size={16} /> Shuffle
            </button>
            {platform.hasOfflineDownloads && tracks.length > 0 && (
              <DownloadButton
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
          {!platform.isTouch && <p className="mb-3 text-xs text-muted">Drag songs to reorder them, or select one and press Alt+↑/↓.</p>}
          <TrackList
            label={playlist.name}
            tracks={tracks}
            keys={keys}
            onMove={(key, to) => void playlistsStore.moveEntry(entryByKey.get(key)!.entryId, to)}
            extras={[{ header: "Added", render: (_, i) => formatRelative(entries[i].addedAt) }]}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => {
              queue.playAll(tracks, { start: i });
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
              { label: "Remove from this playlist", onSelect: () => void playlistsStore.removeEntry(entries[i].entryId) },
            ]}
          />
        </>
      )}

      {menuAt && (
        <TrackMenu
          at={menuAt}
          label="Playlist options"
          onClose={() => setMenuAt(null)}
          actions={[
            { label: "Rename", onSelect: () => setDialog("rename") },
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
          onSubmit={(name) => playlistsStore.rename(id, name)}
        />
      )}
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

/**
 * Android: download the whole playlist for offline listening. Shows how many of its songs are
 * downloaded; while they download, tapping stops the downloads.
 */
function DownloadButton({ tracks, onStart }: { tracks: SourceTrack[]; onStart: () => void }) {
  const state = useOffline();
  const [busy, setBusy] = useState(false);
  const total = tracks.length;
  const done = tracks.filter((t) => state.downloaded.has(offlineKey(t))).length;
  const downloading = state.queue.pending > 0 && tracks.some((t) => state.requested.has(offlineKey(t)));

  useEffect(() => {
    void offline.refresh();
  }, []);

  const start = async () => {
    setBusy(true);
    try {
      onStart();
      await offline.download(tracks);
      toast.show(`Downloading ${total - done} ${total - done === 1 ? "song" : "songs"} in the background`);
    } catch (e) {
      toast.show(`Couldn't start the download: ${errorMessage(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const base = "inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-60";
  if (done === total) {
    return (
      <button type="button" disabled className={base}>
        <DownloadedIcon size={16} className="text-brass" /> Downloaded
      </button>
    );
  }
  if (downloading) {
    return (
      <button type="button" onClick={() => void offline.cancel()} aria-label={`Stop downloading (${done} of ${total} downloaded)`} className={base}>
        <span className="spinner text-brass" aria-hidden="true" /> Stop · {done} of {total}
      </button>
    );
  }
  return (
    <button type="button" disabled={busy} onClick={() => void start()} className={base}>
      <DownloadIcon size={16} /> {done > 0 ? `Download · ${done} of ${total}` : "Download"}
    </button>
  );
}
