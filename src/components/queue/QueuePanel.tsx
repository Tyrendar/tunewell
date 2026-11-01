import { useState, type DragEvent, type KeyboardEvent } from "react";
import { formatDurationMs } from "../../lib/format";
import { current, queuedNext, upcoming, type QueueItem } from "../../queue/queue";
import { queue, useQueueState } from "../../queue/useQueue";
import { usePlayerState } from "../../player/usePlayer";
import { TrackArtwork } from "../ui/Artwork";
import { CloseIcon, GripIcon, PlayIcon, VolumeIcon } from "../ui/icons";

interface QueuePanelProps {
  onClose: () => void;
}

/**
 * "Now playing" + "Next up". Reorder by dragging (or Alt+Up/Down on a focused
 * row), play with double-click or Enter, remove with the x button or Delete.
 */
export function QueuePanel({ onClose }: QueuePanelProps) {
  const q = useQueueState();
  const playing = usePlayerState().status === "playing";
  const now = current(q);
  const next = upcoming(q);
  /** Songs added with Add to queue / Play next: they come first, marked. */
  const added = queuedNext(q).length;
  const [dragUid, setDragUid] = useState<string | null>(null);
  /** Insertion point while dragging: 0..next.length. */
  const [dropAt, setDropAt] = useState<number | null>(null);

  const finishDrag = () => {
    setDragUid(null);
    setDropAt(null);
  };

  const onDragOver = (e: DragEvent<HTMLLIElement>, index: number) => {
    if (!dragUid) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const { top, height } = e.currentTarget.getBoundingClientRect();
    setDropAt(e.clientY < top + height / 2 ? index : index + 1);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (dragUid !== null && dropAt !== null) {
      const from = next.findIndex((i) => i.uid === dragUid);
      // Removing the item first shifts later positions down by one.
      queue.moveUpcoming(dragUid, dropAt > from ? dropAt - 1 : dropAt);
    }
    finishDrag();
  };

  const onRowKeyDown = (e: KeyboardEvent, item: QueueItem, index: number) => {
    if (e.key === "Enter") queue.jumpTo(item.uid);
    else if (e.key === "Delete" || e.key === "Backspace") queue.remove(item.uid);
    else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      queue.moveUpcoming(item.uid, index + (e.key === "ArrowUp" ? -1 : 1));
      // Keep focus on the moved row after React re-renders it.
      requestAnimationFrame(() => document.getElementById(`queue-${item.uid}`)?.focus());
    }
  };

  return (
    <aside aria-label="Queue" className="flex h-full w-80 flex-col border-l border-line bg-panel">
      <header className="flex items-center justify-between px-5 pb-3 pt-5">
        <h2 className="font-display text-lg font-semibold">Queue</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close queue"
          className="rounded-full p-1.5 text-muted hover:bg-raised hover:text-text"
        >
          <CloseIcon size={18} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <h3 className="px-2 pb-2 pt-1 text-xs font-medium text-muted">Now playing</h3>
        {now ? (
          <Row item={now} isCurrent playing={playing} />
        ) : (
          <p className="px-2 pb-2 text-sm text-muted">Nothing yet.</p>
        )}

        <div className="flex items-center justify-between px-2 pb-2 pt-5">
          <h3 className="text-xs font-medium text-muted">
            Next up{next.length > 0 && <span className="ml-1 tabular-nums">({next.length})</span>}
            {added > 0 && <span className="ml-1">· {added} added by you</span>}
          </h3>
          {next.length > 0 && (
            <div className="flex shrink-0 gap-3">
              {added > 0 && (
                <button type="button" onClick={queue.clearQueued} className="text-xs text-muted hover:text-text">
                  Clear added
                </button>
              )}
              <button type="button" onClick={queue.clearUpcoming} className="text-xs text-muted hover:text-text">
                {added > 0 ? "Clear all" : "Clear"}
              </button>
            </div>
          )}
        </div>

        {next.length === 0 ? (
          <p className="px-2 text-sm text-muted">Use a song's ⋯ menu to add it here.</p>
        ) : (
          <ol aria-label="Next up" onDragLeave={(e) => e.currentTarget === e.target && setDropAt(null)}>
            {next.map((item, i) => (
              <li
                key={item.uid}
                id={`queue-${item.uid}`}
                tabIndex={0}
                draggable
                aria-label={`${item.track.title}, ${i + 1} of ${next.length}${i < added ? ", added by you" : ""}`}
                onDragStart={(e) => {
                  setDragUid(item.uid);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", item.uid);
                }}
                onDragOver={(e) => onDragOver(e, i)}
                onDrop={onDrop}
                onDragEnd={finishDrag}
                onDoubleClick={() => queue.jumpTo(item.uid)}
                onKeyDown={(e) => onRowKeyDown(e, item, i)}
                className={`relative rounded-md focus-visible:outline-offset-0 ${dragUid === item.uid ? "opacity-40" : ""}
                  ${i < added ? "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-brass" : ""}`}
              >
                {dropAt === i && <DropLine position="top" />}
                <Row item={item} onRemove={() => queue.remove(item.uid)} onPlay={() => queue.jumpTo(item.uid)} />
                {dropAt === i + 1 && i === next.length - 1 && <DropLine position="bottom" />}
              </li>
            ))}
          </ol>
        )}
      </div>
    </aside>
  );
}

function DropLine({ position }: { position: "top" | "bottom" }) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-brass ${position === "top" ? "-top-px" : "-bottom-px"}`}
    />
  );
}

interface RowProps {
  item: QueueItem;
  isCurrent?: boolean;
  playing?: boolean;
  onPlay?: () => void;
  onRemove?: () => void;
}

function Row({ item, isCurrent = false, playing = false, onPlay, onRemove }: RowProps) {
  const t = item.track;
  return (
    <div className="group flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-raised">
      {!isCurrent && (
        <span className="-ml-1 cursor-grab text-muted opacity-0 group-hover:opacity-100" aria-hidden="true">
          <GripIcon size={14} />
        </span>
      )}
      <div className="relative shrink-0">
        <TrackArtwork track={t} size="small" className="w-10 rounded" />
        {onPlay && (
          <button
            type="button"
            tabIndex={-1}
            onClick={onPlay}
            aria-label={`Play ${t.title}`}
            className="absolute inset-0 hidden items-center justify-center rounded bg-black/50 text-white group-hover:flex"
          >
            <PlayIcon size={14} />
          </button>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className={`truncate text-sm font-medium ${isCurrent ? "text-brass" : ""}`}>{t.title}</p>
        <p className="truncate text-xs text-muted">
          {item.suggested && <span className="mr-1.5 font-medium text-brass">Suggested</span>}
          {t.artist ?? "Unknown artist"}
        </p>
      </div>
      {isCurrent && playing ? (
        <span className="text-brass" aria-label="Playing">
          <VolumeIcon size={15} />
        </span>
      ) : (
        <span className="text-xs tabular-nums text-muted group-hover:hidden">{formatDurationMs(t.durationMs)}</span>
      )}
      {onRemove && (
        <button
          type="button"
          tabIndex={-1}
          onClick={onRemove}
          aria-label={`Remove ${t.title} from queue`}
          className="hidden rounded-full p-1 text-muted hover:text-text group-hover:block"
        >
          <CloseIcon size={14} />
        </button>
      )}
    </div>
  );
}
