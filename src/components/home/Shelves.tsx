import { useState, type ReactNode } from "react";
import { artistApi } from "../../artists/artistStore";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { playerActions, usePlayerState } from "../../player/usePlayer";
import { queue } from "../../queue/useQueue";
import type { RecOrigin, ReleaseItem } from "../../recommendations/engine";
import type { SourceTrack } from "../../sources/types";
import { ArtistLinks } from "../artists/ArtistLinks";
import { TrackArtwork } from "../ui/Artwork";
import { PauseIcon, PlayIcon } from "../ui/icons";

function NewBadge() {
  return <span className="absolute left-2 top-2 rounded-full bg-brass px-2 py-0.5 text-[11px] font-semibold text-brass-ink">New</span>;
}

/** A titled row of tiles that scrolls sideways. */
export function Shelf({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <div className="min-w-0">
          <h2 className="truncate font-display text-xl font-medium">{title}</h2>
          {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      <ul className="-mx-2 flex gap-2 overflow-x-auto pb-2">{children}</ul>
    </section>
  );
}

const PlayBadge = ({ visible, pause }: { visible: boolean; pause: boolean }) => (
  <span
    className={`absolute bottom-2 right-2 inline-flex h-10 w-10 items-center justify-center rounded-full bg-brass text-brass-ink shadow-lg transition-opacity
      ${visible ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`}
  >
    {pause ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
  </span>
);

/** Songs as tiles; playing one plays the shelf from there. */
export function TrackShelf({
  title,
  subtitle,
  tracks,
  action,
  isNew,
  reasonOf,
  originOf,
}: {
  title: string;
  subtitle?: string;
  tracks: SourceTrack[];
  action?: ReactNode;
  /** Songs or videos to mark "New". */
  isNew?: (t: SourceTrack) => boolean;
  /** Why each song is here ("Similar to Portishead · Trip hop"), shown under it. */
  reasonOf?: (t: SourceTrack) => string | undefined;
  /** Where each song came from (recommendations), kept with it in the queue to learn from. */
  originOf?: (t: SourceTrack) => RecOrigin | undefined;
}) {
  const p = usePlayerState();
  if (tracks.length === 0) return null;
  return (
    <Shelf title={title} subtitle={subtitle} action={action}>
      {tracks.map((t, i) => {
        const isCurrent = p.track?.sourceId === t.sourceId;
        const showPause = isCurrent && p.status === "playing";
        return (
          <li key={`${t.sourceId}-${i}`} className="w-40 shrink-0 rounded-xl p-2 transition-colors hover:bg-raised">
            <button
              type="button"
              onClick={() => (isCurrent ? void playerActions.togglePlay() : queue.playAll(tracks, { start: i, originOf }))}
              aria-label={`${showPause ? "Pause" : "Play"} ${t.title}`}
              className="group block w-full text-left"
            >
              <div className="relative">
                <TrackArtwork track={t} size="large" className="w-full rounded-lg" />
                <PlayBadge visible={isCurrent} pause={showPause} />
                {isNew?.(t) && <NewBadge />}
              </div>
              <p className={`mt-3 truncate text-sm font-medium ${isCurrent ? "text-brass" : ""}`}>{t.title}</p>
            </button>
            <p className="truncate text-xs text-muted">
              <ArtistLinks track={t} />
            </p>
            {reasonOf?.(t) && <p className="mt-0.5 line-clamp-2 text-[11px] leading-tight text-muted/80">{reasonOf(t)}</p>}
          </li>
        );
      })}
    </Shelf>
  );
}

/** Albums / singles as tiles; clicking one plays it. */
export function ReleaseShelf({
  title,
  subtitle,
  releases,
  action,
  isNew,
}: {
  title: string;
  subtitle?: string;
  releases: ReleaseItem[];
  action?: ReactNode;
  /** Releases to mark "New". */
  isNew?: (r: ReleaseItem) => boolean;
}) {
  const [loading, setLoading] = useState<string | null>(null);
  if (releases.length === 0) return null;
  const play = async (r: ReleaseItem) => {
    setLoading(r.id);
    try {
      const album = await artistApi.album(r.id);
      if (album.tracks.length > 0) queue.playAll(album.tracks);
      else toast.show(`${r.title} has no playable songs.`);
    } catch (e) {
      toast.show(`Couldn't play ${r.title}: ${errorMessage(e)}`);
    } finally {
      setLoading(null);
    }
  };
  return (
    <Shelf title={title} subtitle={subtitle} action={action}>
      {releases.map((r) => (
        <li key={r.id} className="w-40 shrink-0 rounded-xl p-2 transition-colors hover:bg-raised">
          <button type="button" onClick={() => void play(r)} aria-label={`Play ${r.title}`} className="group block w-full text-left" aria-busy={loading === r.id}>
            <div className="relative">
              <TrackArtwork track={{ sourceId: r.id, artworkUrl: r.artworkUrl }} size="large" className="w-full rounded-lg" />
              <PlayBadge visible={loading === r.id} pause={false} />
              {isNew?.(r) && <NewBadge />}
            </div>
            <p className="mt-3 truncate text-sm font-medium">{r.title}</p>
          </button>
          <p className="truncate text-xs text-muted">
            <ArtistLinks track={{ artist: r.artist || null, artistRefs: r.artistRefs }} />
            {r.kind || r.year ? <span>{`, ${[r.kind, r.year].filter(Boolean).join(" ")}`}</span> : null}
          </p>
        </li>
      ))}
    </Shelf>
  );
}
