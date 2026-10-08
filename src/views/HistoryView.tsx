import { useEffect, useMemo, useState } from "react";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, HistoryIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { formatDay, formatDurationMs, formatTimeOfDay, sameDay } from "../lib/format";
import { toSourceTrack, type HistoryEntry } from "../library/types";
import { historyStore, useHistoryState } from "../library/useLibrary";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";

/** Listens grouped by calendar day, newest first. */
function byDay(entries: HistoryEntry[]): { label: string; entries: HistoryEntry[] }[] {
  const groups: { label: string; entries: HistoryEntry[] }[] = [];
  for (const e of entries) {
    const last = groups[groups.length - 1];
    if (last && sameDay(last.entries[0].startedAt, e.startedAt)) last.entries.push(e);
    else groups.push({ label: formatDay(e.startedAt), entries: [e] });
  }
  return groups;
}

const listened = (e: HistoryEntry) => (e.completedAt ? "To the end" : formatDurationMs(e.durationPlayedMs));

export function HistoryView() {
  const h = useHistoryState();
  const player = usePlayerState();
  const [selected, setSelected] = useState<string | null>(null);
  const groups = useMemo(() => byDay(h.entries), [h.entries]);

  useEffect(() => {
    void historyStore.load();
  }, []);

  return (
    <>
      <PageHeader title="History" />

      {h.status === "error" && h.entries.length === 0 ? (
        <EmptyState
          icon={AlertIcon}
          title="Couldn't load your history"
          action={
            <button
              type="button"
              onClick={() => void historyStore.load()}
              className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink"
            >
              Try again
            </button>
          }
        >
          {h.error}
        </EmptyState>
      ) : h.entries.length === 0 && h.status !== "ready" ? (
        <TrackListSkeleton />
      ) : h.entries.length === 0 ? (
        <EmptyState icon={HistoryIcon} title="Nothing played yet">
          Songs you listen to for 30 seconds or more (or half of a shorter song) appear here.
        </EmptyState>
      ) : (
        <div className="space-y-10">
          {groups.map((g) => {
            const tracks = g.entries.map((e) => toSourceTrack(e.track));
            return (
              <section key={g.label + g.entries[0].id} aria-label={g.label}>
                <h2 className="mb-3 font-display text-xl font-medium">{g.label}</h2>
                <TrackList
                  label={`Played ${g.label}`}
                  tracks={tracks}
                  keys={g.entries.map((e) => `h${e.id}`)}
                  extras={[
                    { header: "Time", render: (_, i) => formatTimeOfDay(g.entries[i].startedAt) },
                    { header: "Listened", render: (_, i) => listened(g.entries[i]) },
                  ]}
                  selectedId={selected}
                  onSelect={setSelected}
                  onActivate={(t) => queue.playNow(t)}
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
              </section>
            );
          })}
          {h.hasMore && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void historyStore.loadMore()}
                disabled={h.loadingMore}
                className="rounded-full bg-raised px-5 py-2 text-sm font-medium hover:bg-line disabled:opacity-50"
              >
                {h.loadingMore ? "Loading…" : "Show older"}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
