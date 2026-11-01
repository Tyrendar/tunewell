import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, LibraryIcon, ShuffleIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { formatRelative } from "../lib/format";
import { errorMessage } from "../lib/errors";
import { toast } from "../lib/toasts";
import { platform } from "../platform";
import { libraryStore, useLibraryState } from "../library/useLibrary";
import { toSourceTrack, type LibraryTrack, type LibraryViewId } from "../library/types";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { shuffleTaste } from "../queue/shuffle/taste";
import { queue } from "../queue/useQueue";
import { buttonRow } from "../components/ui/buttonRow";

const TABS: {
  id: TabId;
  label: string;
  column: string;
  value: (t: LibraryTrack) => string;
  empty: string;
}[] = [
  {
    id: "recently_played",
    label: "Recently played",
    column: "Played",
    value: (t) => (t.lastPlayedAt ? formatRelative(t.lastPlayedAt) : ""),
    empty: "Songs you listen to for a while show up here.",
  },
  {
    id: "recently_added",
    label: "Recently added",
    column: "Added",
    value: (t) => (t.libraryAddedAt ? formatRelative(t.libraryAddedAt) : ""),
    empty: "Play a song and it's added to your library.",
  },
  {
    id: "most_played",
    label: "Most played",
    column: "Plays",
    value: (t) => `${t.playCount} ${t.playCount === 1 ? "play" : "plays"}`,
    empty: "Your most played songs will rank here.",
  },
];

type TabId = "recently_played" | "recently_added" | "most_played";
type Period = "all" | "4w";

/** Remembered across visits. */
let lastTab: TabId = "recently_played";
let lastPeriod: Period = "all";

export function LibraryView() {
  const [tab, setTab] = useState<TabId>(lastTab);
  const [period, setPeriod] = useState<Period>(lastPeriod);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const lib = useLibraryState();
  const player = usePlayerState();
  const viewId: LibraryViewId = tab === "most_played" && period === "4w" ? "most_played_4w" : tab;
  const view = lib[viewId];
  const meta = TABS.find((t) => t.id === tab)!;
  const emptyText =
    viewId === "most_played_4w" ? "Songs you've listened to over the last four weeks rank here." : meta.empty;

  useEffect(() => {
    lastTab = tab;
    lastPeriod = period;
    void libraryStore.load(viewId);
  }, [tab, period, viewId]);

  const bySourceId = useMemo(() => new Map(view.tracks.map((t) => [t.sourceId, t])), [view.tracks]);
  const tracks = useMemo(() => view.tracks.map(toSourceTrack), [view.tracks]);

  const onTabKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    setTab(next.id);
    document.getElementById(`library-tab-${next.id}`)?.focus();
  };

  return (
    <>
      <PageHeader title="Library" />
      {platform.isAndroid && <ShuffleLibraryButton />}

      <div role="tablist" aria-label="Library views" onKeyDown={onTabKeyDown} className={`mb-6 ${buttonRow} gap-2`}>
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`library-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={t.id === tab}
            tabIndex={t.id === tab ? 0 : -1}
            onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors
              ${t.id === tab ? "bg-text text-ink" : "bg-raised text-muted hover:text-text"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "most_played" && (
        <div role="radiogroup" aria-label="Period" className="-mt-2 mb-5 flex gap-1 text-xs">
          {(
            [
              ["all", "All time"],
              ["4w", "Last 4 weeks"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={period === id}
              onClick={() => setPeriod(id)}
              className={`rounded-full px-3 py-1 ${period === id ? "bg-raised text-text" : "text-muted hover:text-text"}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {lib.notice && (
        <div role="alert" className="mb-4 flex items-center justify-between rounded-lg border border-line px-4 py-2 text-sm">
          <span className="text-danger">{lib.notice}</span>
          <button type="button" onClick={libraryStore.dismissNotice} className="text-muted hover:text-text">
            Dismiss
          </button>
        </div>
      )}

      <section role="tabpanel" aria-labelledby={`library-tab-${tab}`}>
        {view.status === "error" ? (
          <EmptyState
            icon={AlertIcon}
            title="Couldn't load your library"
            action={
              <button
                type="button"
                onClick={() => void libraryStore.load(viewId)}
                className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink"
              >
                Try again
              </button>
            }
          >
            {view.error}
          </EmptyState>
        ) : view.tracks.length === 0 && (view.status === "loading" || view.status === "idle") ? (
          <TrackListSkeleton />
        ) : view.tracks.length === 0 ? (
          <EmptyState icon={LibraryIcon} title={`Nothing in "${meta.label}" yet`}>
            {emptyText}
          </EmptyState>
        ) : (
          <TrackList
            label={meta.label}
            tracks={tracks}
            extras={[{ header: meta.column, render: (t) => meta.value(bySourceId.get(t.sourceId)!) }]}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onActivate={(t) => queue.playNow(t)}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={false}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
              { label: "Remove from library", onSelect: () => void libraryStore.remove(bySourceId.get(t.sourceId)!.id) },
            ]}
          />
        )}
      </section>
    </>
  );
}

/**
 * Android: all your songs (library and favorites) in a Smart Shuffle, whatever the mode
 * chosen: a whole library suits an order that follows your taste.
 */
function ShuffleLibraryButton() {
  const [busy, setBusy] = useState(false);
  const shuffle = async () => {
    setBusy(true);
    try {
      const songs = await shuffleTaste.librarySongs();
      if (songs.length === 0) toast.show("Play a few songs first: your library is empty.");
      else queue.playAll(songs, { shuffle: true, mode: "smart" });
    } catch (e) {
      toast.show(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void shuffle()}
      className="mb-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink disabled:opacity-60"
    >
      <ShuffleIcon size={16} /> Shuffle library
    </button>
  );
}
