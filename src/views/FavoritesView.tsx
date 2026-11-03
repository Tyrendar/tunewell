import { useMemo, useState } from "react";
import { coverOf, recentlyPlayed } from "../home/recentlyPlayed";
import { DownloadButton, RemoveDownloadDialog } from "../components/playlists/DownloadButton";
import { offlineKey, useOffline } from "../cache/offline";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { PlaylistRecommendations } from "../components/playlists/PlaylistRecommendations";
import { PlaylistToolbar, usePlaylistTools } from "../components/playlists/PlaylistTools";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, HeartIcon, PlayIcon, QueueIcon, ShuffleIcon } from "../components/ui/icons";
import { favoriteKey } from "../favorites/favoritesStore";
import { favoritesStore, useFavoritesState } from "../favorites/useFavorites";
import { formatRelative } from "../lib/format";
import { toSourceTrack } from "../library/types";
import { platform } from "../platform";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import type { SourceTrack } from "../sources";
import { buttonRow } from "../components/ui/buttonRow";

/** Up to four artworks of the newest favorites, for the cover mosaic. */
export function favoritesCoverUrls(tracks: { artworkUrl: string | null }[]): string[] {
  const urls: string[] = [];
  for (const t of tracks) {
    if (t.artworkUrl && !urls.includes(t.artworkUrl)) urls.push(t.artworkUrl);
    if (urls.length === 4) break;
  }
  return urls;
}

/** Favorites, shown and used like a playlist (newest first is its own order). */
/** Home lists Favorites among what you played lately (Android). */
const playedFavorites = (tracks: SourceTrack[]) =>
  void recentlyPlayed.played({ kind: "favorites", id: "favorites", title: "Favorites", artworkUrls: coverOf(tracks) });

export function FavoritesView() {
  const fav = useFavoritesState();
  const player = usePlayerState();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uncache, setUncache] = useState(false);
  const offlineState = useOffline();

  const rows = useMemo(() => fav.tracks.map((t) => ({ key: favoriteKey(t), track: t, item: t })), [fav.tracks]);
  const tools = usePlaylistTools(rows);
  const allTracks = useMemo(() => fav.tracks.map(toSourceTrack), [fav.tracks]);
  const shownTracks = useMemo(() => tools.visible.map((r) => toSourceTrack(r.track)), [tools.visible]);
  const seedTracks = useMemo(() => fav.tracks.map((t) => ({ ...toSourceTrack(t), playCount: t.playCount })), [fav.tracks]);
  const coverUrls = useMemo(() => favoritesCoverUrls(fav.tracks), [fav.tracks]);
  const count = allTracks.length;
  const totalMinutes = Math.round(fav.tracks.reduce((sum, t) => sum + (t.durationMs ?? 0), 0) / 60_000);

  const addFavorite = async (track: SourceTrack) => {
    if (!favoritesStore.isFavorite(track)) await favoritesStore.toggle(track);
  };

  return (
    <>
      <header className="mb-8 flex flex-wrap items-end gap-6">
        {coverUrls.length > 0 ? (
          <PlaylistCover name="Favorites" urls={coverUrls} className="w-40 rounded-xl shadow-2xl shadow-black/40" />
        ) : (
          <div aria-hidden="true" className="flex aspect-square w-40 items-center justify-center rounded-xl bg-brass text-brass-ink shadow-2xl shadow-black/40">
            <HeartIcon size={56} />
          </div>
        )}
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-xs font-medium text-muted">Playlist</p>
          <h1 className="mt-1 truncate font-display text-4xl font-semibold tracking-tight lg:text-5xl">Favorites</h1>
          <p className="mt-2 text-sm text-muted">
            {count} {count === 1 ? "song" : "songs"}
            {totalMinutes > 0 && `, ${totalMinutes} min`}
          </p>
          {count > 0 && (
            <div className={`mt-5 ${buttonRow} items-center gap-3`}>
              <button
                type="button"
                disabled={shownTracks.length === 0}
                onClick={() => (queue.playAll(shownTracks, { shuffle: false }), playedFavorites(allTracks))}
                className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink
                  transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 disabled:hover:scale-100"
              >
                <PlayIcon size={16} /> Play
              </button>
              <button
                type="button"
                disabled={shownTracks.length === 0}
                onClick={() => (queue.playAll(shownTracks, { shuffle: true }), playedFavorites(allTracks))}
                className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
              >
                <ShuffleIcon size={16} /> Shuffle
              </button>
              {platform.hasOfflineDownloads && <DownloadButton collection="favorites" name="Favorites" tracks={allTracks} />}
              {!offlineState.kept.favorites && allTracks.some((t) => offlineState.downloaded.has(offlineKey(t))) && (
                <button
                  type="button"
                  onClick={() => setUncache(true)}
                  className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line"
                >
                  {platform.hasOfflineDownloads ? "Remove download" : "Remove from cache"}
                </button>
              )}
              <button
                type="button"
                onClick={() => queue.addAllToQueue(shownTracks)}
                className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line"
              >
                <QueueIcon size={16} /> Add all to queue
              </button>
            </div>
          )}
        </div>
      </header>

      {fav.notice && (
        <div role="alert" className="mb-4 flex items-center justify-between rounded-lg border border-line px-4 py-2 text-sm">
          <span className="text-danger">{fav.notice}</span>
          <button type="button" onClick={favoritesStore.dismissNotice} className="text-muted hover:text-text">
            Dismiss
          </button>
        </div>
      )}

      {fav.status === "error" ? (
        <EmptyState
          icon={AlertIcon}
          title="Couldn't load your favorites"
          action={
            <button
              type="button"
              onClick={() => void favoritesStore.load()}
              className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink"
            >
              Try again
            </button>
          }
        >
          {fav.error}
        </EmptyState>
      ) : count === 0 && (fav.status === "loading" || fav.status === "idle") ? (
        <TrackListSkeleton />
      ) : count === 0 ? (
        <EmptyState icon={HeartIcon} title="No favorites yet">
          Tap the heart on any song to save it here.
        </EmptyState>
      ) : (
        <>
          <PlaylistToolbar label="Favorites" query={tools.query} onQuery={tools.setQuery} sort={tools.sort} onSort={tools.setSort} />
          {shownTracks.length === 0 && <p className="py-6 text-sm text-muted">No favorites match “{tools.query.trim()}”.</p>}
          <TrackList
            label="Favorites"
            tracks={shownTracks}
            keys={tools.visible.map((r) => r.key)}
            extras={[{ header: "Added", render: (_, i) => formatRelative(tools.visible[i].item.favoritedAt) }]}
            selectedId={selectedId}
            onSelect={setSelectedId}
            // Plays from that song through the rest of the list, as shown.
            onActivate={(_, i) => (queue.playAll(shownTracks, { start: i }), playedFavorites(allTracks))}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={false}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
              { label: "Remove from favorites", onSelect: () => void favoritesStore.toggle(t) },
            ]}
          />
        </>
      )}

      <PlaylistRecommendations listKey="favorites" tracks={seedTracks} addTo="Favorites" onAdd={addFavorite} />
      {uncache && <RemoveDownloadDialog collection="favorites" name="Favorites" onClose={() => setUncache(false)} />}
    </>
  );
}
