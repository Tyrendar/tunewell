import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { formatDurationMs } from "../../lib/format";
import type { SourceTrack } from "../../sources";
import { TrackArtwork } from "../ui/Artwork";
import { ClockIcon, DownloadedIcon, MoreIcon, PauseIcon, PlayIcon, VolumeIcon } from "../ui/icons";
import { offline, offlineKey, useOffline } from "../../cache/offline";
import { describeRemoval } from "../playlists/DownloadButton";
import { toast } from "../../lib/toasts";
import { TrackMenu, type MenuAction } from "../ui/TrackMenu";
import { FavoriteButton } from "../ui/FavoriteButton";
import { favoritesStore } from "../../favorites/useFavorites";
import { addToPlaylist } from "../../playlists/usePlaylists";
import { songInfo } from "../../tracks/songInfo";
import { ArtistLinks } from "../artists/ArtistLinks";
import { artistRefsOf } from "../../artists/artistStore";
import { useNavigate } from "../../navigation";
import { platform } from "../../platform";

interface TrackListProps {
  tracks: SourceTrack[];
  /** Accessible name of the list (e.g. "Search results"). */
  label: string;
  /** Up to two extra columns before the duration (e.g. "Last played"). Renderers get the row index too. */
  extras?: { header: string; render: (track: SourceTrack, index: number) => ReactNode }[];
  /** Selected row key (see `keys`). */
  selectedId: string | null;
  onSelect: (key: string) => void;
  /** Row keys, parallel to `tracks`; needed when a song can appear twice. Default: sourceId. */
  keys?: string[];
  /** Enables reordering (drag, or Alt+Up/Down on the selected row). `toIndex` is the new position. */
  onMove?: (key: string, toIndex: number) => void;
  /** Double-click or Enter: play this row. */
  onActivate: (track: SourceTrack, index: number) => void;
  /** The track in the player, highlighted in the list. */
  currentId: string | null;
  /** Whether that track is playing (its hover button pauses instead). */
  playing: boolean;
  onTogglePlay: () => void;
  /** Menu entries for a row (⋯ button or right-click). */
  menuActions: (track: SourceTrack, index: number) => MenuAction[];
  /** True while newer results are loading: shown, but visibly stale. */
  stale: boolean;
  /** Lets the search box move focus into the list (Down arrow). */
  listRef?: React.RefObject<HTMLDivElement | null>;
}

const optionId = (sourceId: string) => `result-${sourceId}`;

// # | title + artist | album (wide windows) | [extra] | ♥ | duration | ⋯
const ROW =
  "grid grid-cols-[2rem_minmax(0,1fr)_1.75rem_3.5rem_2rem] items-center gap-3 px-3 lg:grid-cols-[2rem_minmax(0,1.3fr)_minmax(0,1fr)_1.75rem_3.5rem_2rem]";
// Phones: title + artist | ♥ | ⋯ (tap a row to play it).
const TOUCH_ROW = "grid grid-cols-[minmax(0,1fr)_2rem_2rem] items-center gap-2 px-1";
const ROW_WITH_EXTRA =
  "grid grid-cols-[2rem_minmax(0,1fr)_7rem_1.75rem_3.5rem_2rem] items-center gap-3 px-3 lg:grid-cols-[2rem_minmax(0,1.3fr)_minmax(0,1fr)_7rem_1.75rem_3.5rem_2rem]";
const ROW_WITH_TWO =
  "grid grid-cols-[2rem_minmax(0,1fr)_5rem_6rem_1.75rem_3.5rem_2rem] items-center gap-3 px-3 lg:grid-cols-[2rem_minmax(0,1.3fr)_minmax(0,1fr)_5rem_6rem_1.75rem_3.5rem_2rem]";

/** The last key or press was Tab (focus that follows it came from the keyboard). */
let tabbedIn = false;
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (e) => (tabbedIn = e.key === "Tab"), true);
  document.addEventListener("pointerdown", () => (tabbedIn = false), true);
}

/**
 * A list of tracks as a listbox: click or arrow keys select (Home/End jump),
 * Enter/double-click plays, ⋯ or right-click opens the track menu.
 * Focus stays on the list; aria-activedescendant points at the selected row.
 */
export function TrackList({
  tracks: results,
  label,
  extras = [],
  keys,
  onMove,
  selectedId,
  onSelect,
  onActivate,
  currentId,
  playing,
  onTogglePlay,
  menuActions,
  stale,
  listRef,
}: TrackListProps) {
  const touch = platform.isTouch;
  /** Android: mark songs that are available offline. */
  const showOffline = platform.hasOfflineDownloads;
  const offlineState = useOffline();
  const row = touch ? TOUCH_ROW : [ROW, ROW_WITH_EXTRA, ROW_WITH_TWO][Math.min(extras.length, 2)];
  const ownRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ result: SourceTrack; index: number; key: string; at: { x: number; y: number } } | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  /** Insertion point while dragging: 0..tracks.length. */
  const [dropAt, setDropAt] = useState<number | null>(null);
  const keyAt = (i: number) => keys?.[i] ?? results[i].sourceId;
  const navigate = useNavigate();
  const ref = listRef ?? ownRef;
  const selectedIndex = results.findIndex((_, i) => keyAt(i) === selectedId);

  useEffect(() => {
    if (selectedId) document.getElementById(optionId(selectedId))?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const endDrag = () => {
    setDragKey(null);
    setDropAt(null);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>, index: number) => {
    if (!onMove || dragKey === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const { top, height } = e.currentTarget.getBoundingClientRect();
    setDropAt(e.clientY < top + height / 2 ? index : index + 1);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (onMove && dragKey !== null && dropAt !== null) {
      const from = results.findIndex((_, i) => keyAt(i) === dragKey);
      // Taking the row out first shifts later positions down by one.
      onMove(dragKey, dropAt > from ? dropAt - 1 : dropAt);
    }
    endDrag();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const last = results.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(selectedIndex + 1, last),
      ArrowUp: Math.max(selectedIndex - 1, 0),
      Home: 0,
      End: last,
    };
    // Shift+F10 / the Menu key: open the menu for the selected row.
    if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && selectedIndex >= 0) {
      e.preventDefault();
      const key = keyAt(selectedIndex);
      const row = document.getElementById(optionId(key))?.getBoundingClientRect();
      setMenu({ result: results[selectedIndex], index: selectedIndex, key, at: { x: (row?.right ?? 300) - 200, y: (row?.bottom ?? 200) + 4 } });
      return;
    }
    if (onMove && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && selectedIndex >= 0) {
      e.preventDefault();
      onMove(keyAt(selectedIndex), selectedIndex + (e.key === "ArrowUp" ? -1 : 1));
      return;
    }
    if (e.key === "Enter" && selectedIndex >= 0) {
      e.preventDefault();
      onActivate(results[selectedIndex], selectedIndex);
      return;
    }
    // Plain keys only: Ctrl+arrows are app shortcuts (volume, next/previous), Alt+arrows reorder.
    const modified = e.ctrlKey || e.metaKey || e.altKey;
    if (e.key in moves && results.length > 0 && !modified) {
      e.preventDefault();
      onSelect(keyAt(moves[e.key]));
    }
  };

  return (
    <div className={`transition-opacity duration-200 ${stale ? "opacity-50" : ""}`}>
      {!touch && <div className={`${row} border-b border-line pb-2 text-xs text-muted`} aria-hidden="true">
        <span className="text-right">#</span>
        <span>Title</span>
        <span className="hidden lg:block">Album</span>
        {extras.slice(0, 2).map((x) => (
          <span key={x.header} className="truncate">
            {x.header}
          </span>
        ))}
        <span />
        <span className="flex justify-end"><ClockIcon size={15} /></span>
        <span />
      </div>}
      <div
        ref={ref}
        role="listbox"
        aria-label={label}
        aria-busy={stale}
        tabIndex={0}
        aria-activedescendant={selectedId ? optionId(selectedId) : undefined}
        onKeyDown={onKeyDown}
        // Keyboard users who Tab into the list start on the first row. Focus also comes from
        // taps, a closed dialog or the app coming back: selecting row 1 then would scroll the
        // page back to the top.
        onFocus={(e) => {
          if (e.target === e.currentTarget && tabbedIn && !selectedId && results.length > 0) onSelect(keyAt(0));
        }}
        className="mt-2 rounded-lg focus-visible:outline-offset-4"
      >
        {results.map((r, i) => {
          const rowKey = keyAt(i);
          const selected = rowKey === selectedId;
          const current = r.sourceId === currentId;
          return (
            <div
              key={rowKey}
              id={optionId(rowKey)}
              role="option"
              draggable={!touch && onMove !== undefined}
              onDragStart={(e) => {
                setDragKey(rowKey);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", rowKey);
              }}
              onDragOver={(e) => onDragOver(e, i)}
              onDrop={onDrop}
              onDragEnd={endDrag}
              aria-selected={selected}
              onClick={() => (touch ? onActivate(r, i) : onSelect(rowKey))}
              onDoubleClick={() => onActivate(r, i)}
              onContextMenu={(e) => {
                e.preventDefault();
                onSelect(rowKey);
                setMenu({ result: r, index: i, key: rowKey, at: { x: e.clientX, y: e.clientY } });
              }}
              // Off-screen rows skip layout and painting (big playlists scroll smoothly).
              className={`${row} group relative cursor-default rounded-md py-2 text-sm transition-colors
                [content-visibility:auto] [contain-intrinsic-size:auto_56px]
                ${dragKey === rowKey ? "opacity-40" : ""}
                ${selected ? "bg-raised" : "hover:bg-raised/50"}`}
            >
              {dropAt !== null && dragKey !== null && (dropAt === i || (dropAt === i + 1 && i === results.length - 1)) && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-brass
                    ${dropAt === i ? "top-0" : "bottom-0"}`}
                />
              )}
              {!touch && <span className="relative flex justify-end tabular-nums text-muted">
                <span className="group-hover:invisible">
                  {current ? (
                    <span className="text-brass" aria-label="Now playing">
                      <VolumeIcon size={15} />
                    </span>
                  ) : (
                    i + 1
                  )}
                </span>
                {/* Hover play button; keyboard users press Enter on the selected row. */}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={current && playing ? `Pause ${r.title}` : `Play ${r.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (current) onTogglePlay();
                    else onActivate(r, i);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className="absolute inset-y-0 right-0 hidden items-center text-text group-hover:flex"
                >
                  {current && playing ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
                </button>
              </span>}
              <div className="flex min-w-0 items-center gap-3">
                <TrackArtwork track={r} size="small" className="w-10 shrink-0 rounded" />
                <div className="min-w-0">
                  <p className={`truncate font-medium ${current ? "text-brass" : ""}`}>{r.title}</p>
                  <p className="truncate text-xs text-muted">
                    {showOffline && offlineState.downloaded.has(offlineKey(r)) && (
                      <DownloadedIcon size={12} role="img" aria-label="Downloaded" className="mr-1 inline-block align-[-1px] text-brass" />
                    )}
                    {/* Phones: plain text, so a tap anywhere on the row plays it ("Go to" is in the ⋯ menu). */}
                    {touch ? r.artist ?? "Unknown artist" : <ArtistLinks track={r} focusable={false} />}
                  </p>
                </div>
              </div>
              {!touch && <span className="hidden truncate text-muted lg:block">{r.album ?? ""}</span>}
              {!touch && extras.slice(0, 2).map((x) => (
                <span key={x.header} className="truncate text-sm text-muted">
                  {x.render(r, i)}
                </span>
              ))}
              {/* Visible on hover, or always once it's a favorite. */}
              <FavoriteButton track={r} size={touch ? 18 : 15} className={touch ? "" : "invisible group-hover:visible data-[favorite=true]:visible"} />
              {!touch && <span className="text-right tabular-nums text-muted">{formatDurationMs(r.durationMs)}</span>}
              <button
                type="button"
                tabIndex={-1}
                aria-label={`More options for ${r.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(rowKey);
                  const box = e.currentTarget.getBoundingClientRect();
                  setMenu({ result: r, index: i, key: rowKey, at: { x: box.right - 176, y: box.bottom + 4 } });
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`flex justify-center rounded-full p-1 text-muted hover:text-text
                  ${touch || menu?.key === rowKey ? "visible" : "invisible group-hover:visible"}`}
              >
                <MoreIcon size={16} />
              </button>
            </div>
          );
        })}
      </div>
      {menu && (
        <TrackMenu
          at={menu.at}
          label={`Options for ${menu.result.title}`}
          actions={[
            ...menuActions(menu.result, menu.index),
            { label: "Add to playlist…", onSelect: () => addToPlaylist.open(menu.result) },
            ...artistRefsOf(menu.result).map((ref) => ({ label: `Go to ${ref.name}`, onSelect: () => navigate("artist", ref) })),
            { label: "Song info", onSelect: () => songInfo.open(menu.result) },
            ...(offlineState.downloaded.has(offlineKey(menu.result))
              ? [{
                  label: platform.hasOfflineDownloads ? "Remove download" : "Remove from cache",
                  onSelect: () =>
                    void offline.removeSongs([menu.result]).then(
                      (r) => toast.show(describeRemoval(r)),
                      () => toast.show("Couldn't remove the song from the cache", "error"),
                    ),
                }]
              : []),
            favoritesStore.isFavorite(menu.result)
              ? { label: "Remove from favorites", onSelect: () => void favoritesStore.toggle(menu.result) }
              : { label: "Add to favorites", onSelect: () => void favoritesStore.toggle(menu.result) },
          ]}
          onClose={() => {
            setMenu(null);
            ref.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

/** Placeholder rows for a first load, shaped like real rows. */
export function TrackListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="mt-9 space-y-1">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`${ROW} py-2`}>
          <span />
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 shrink-0 animate-pulse rounded bg-raised" />
            <div className="w-full space-y-2">
              <div className="h-3 animate-pulse rounded bg-raised" style={{ width: `${55 - (i % 3) * 10}%` }} />
              <div className="h-2.5 w-1/4 animate-pulse rounded bg-raised" />
            </div>
          </div>
          <div className="hidden h-3 w-1/2 animate-pulse rounded bg-raised lg:block" />
          <span />
          <div className="ml-auto h-3 w-8 animate-pulse rounded bg-raised" />
          <span />
        </div>
      ))}
    </div>
  );
}
