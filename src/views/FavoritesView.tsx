import { useMemo, useState } from "react";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, HeartIcon, PlayIcon, QueueIcon, ShuffleIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { favoriteKey } from "../favorites/favoritesStore";
import { favoritesStore, useFavoritesState } from "../favorites/useFavorites";
import { formatRelative } from "../lib/format";
import { toSourceTrack } from "../library/types";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";

export function FavoritesView() {
  const fav = useFavoritesState();
  const player = usePlayerState();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const tracks = useMemo(() => fav.tracks.map(toSourceTrack), [fav.tracks]);
  const favoritedAt = useMemo(() => new Map(fav.tracks.map((t) => [favoriteKey(t), t.favoritedAt])), [fav.tracks]);
  const count = tracks.length;

  return (
    <>
      <PageHeader title="Favorites">
        {count > 0 && (
          <p className="text-sm text-muted">
            {count} {count === 1 ? "song" : "songs"}
          </p>
        )}
      </PageHeader>

      {count > 0 && (
        <div className="mb-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => queue.playAll(tracks, { shuffle: false })}
            className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink
              transition-transform hover:scale-105 active:scale-95"
          >
            <PlayIcon size={16} /> Play all
          </button>
          <button
            type="button"
            onClick={() => queue.playAll(tracks, { shuffle: true })}
            className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line"
          >
            <ShuffleIcon size={16} /> Shuffle
          </button>
          <button
            type="button"
            onClick={() => queue.addAllToQueue(tracks)}
            className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line"
          >
            <QueueIcon size={16} /> Add all to queue
          </button>
        </div>
      )}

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
        <TrackList
          label="Favorites"
          tracks={tracks}
          extras={[{ header: "Added", render: (t) => formatRelative(favoritedAt.get(favoriteKey(t)) ?? 0) }]}
          selectedId={selectedId}
          onSelect={setSelectedId}
          // Double-click plays from that song through the rest of the favorites.
          onActivate={(_, i) => queue.playAll(tracks, { start: i })}
          currentId={player.track?.sourceId ?? null}
          playing={player.status === "playing"}
          onTogglePlay={() => void playerActions.togglePlay()}
          stale={false}
          menuActions={(t) => [
            { label: "Play now", onSelect: () => queue.playNow(t) },
            { label: "Play next", onSelect: () => queue.playNext(t) },
            { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
          ]}
        />
      )}
    </>
  );
}
