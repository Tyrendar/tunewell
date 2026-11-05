import { useEffect, useState } from "react";
import { PlaylistTile } from "../components/search/ResultTiles";
import { TrackList } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { PodcastIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { formatRelative } from "../lib/format";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { episodes, useEpisodes } from "../podcasts/episodes";
import { newEpisodes, shows, useShows } from "../podcasts/shows";
import { queue } from "../queue/useQueue";

/** Shows (Android): the podcasts you saved, and their new episodes until you've played them. */
export function ShowsView({ onNavigate }: ViewProps) {
  const state = useShows();
  useEpisodes();
  const player = usePlayerState();
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    void shows.load().then(() => shows.checkIfDue());
  }, []);
  const fresh = newEpisodes(state, (t) => episodes.get(t)?.done === true);

  const check = () =>
    void shows.check().then((found) => toast.show(found > 0 ? `${found} new ${found === 1 ? "episode" : "episodes"}` : "No new episodes"));

  return (
    <div className="space-y-8 pb-8">
      <PageHeader title="Shows">
        {state.shows.length > 0 && (
          <button type="button" disabled={state.checking} onClick={check} className="rounded-full bg-raised px-4 py-2 text-sm font-medium hover:bg-line disabled:opacity-50">
            {state.checking ? "Checking…" : "Check for new episodes"}
          </button>
        )}
      </PageHeader>

      {state.loaded && state.shows.length === 0 && (
        <EmptyState
          icon={PodcastIcon}
          title="No shows yet"
          action={
            <button type="button" onClick={() => onNavigate("search")} className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink">
              Find podcasts
            </button>
          }
        >
          Open a podcast (Search › Podcasts) and tap Save show. Its new episodes appear here, and every episode carries on where you left off.
        </EmptyState>
      )}

      {fresh.length > 0 && (
        <section aria-labelledby="new-episodes" className="space-y-3">
          <h2 id="new-episodes" className="font-display text-xl font-medium">New episodes</h2>
          <TrackList
            label="New episodes"
            tracks={fresh}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => queue.playAll(fresh, { start: i })}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={false}
            badge={(t) => episodes.label(t)}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
              { label: "Mark as played", onSelect: () => episodes.mark(t, true) },
            ]}
          />
        </section>
      )}

      {state.shows.length > 0 && (
        <section aria-labelledby="your-shows" className="space-y-3">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="your-shows" className="font-display text-xl font-medium">Your shows</h2>
            {state.checkedAt > 0 && <p className="text-xs text-muted">Checked {formatRelative(state.checkedAt)}</p>}
          </div>
          <ul className="-mx-2 grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-5 [&>li]:w-auto">
            {state.shows.map((s) => (
              <PlaylistTile key={s.id} playlist={{ id: s.id, title: s.title, author: s.author, trackCount: null, artworkUrl: s.artworkUrl }} label="Podcast" />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
