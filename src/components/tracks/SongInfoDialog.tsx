import { useEffect, useState } from "react";
import { formatDurationMs } from "../../lib/format";
import { toast } from "../../lib/toasts";
import { sourceName } from "../../sources/sourceInfo";
import { songInfo, useSongInfoTrack } from "../../tracks/songInfo";
import { TrackArtwork } from "../ui/Artwork";
import { ArtistLinks } from "../artists/ArtistLinks";
import { Dialog } from "../ui/Dialog";

/** Details of one song. Rendered once by the app. */
export function SongInfoDialog() {
  const track = useSongInfoTrack();
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    if (track) void sourceName(track.source).then(setSource);
  }, [track]);

  if (!track) return null;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(track.sourceUrl ?? "");
      toast.show("Link copied");
    } catch {
      toast.show("Couldn't copy the link", "error");
    }
  };

  const rows: [string, string][] = [
    ["Artist", track.artist ?? "Unknown"],
    ["Album", track.album ?? "Unknown"],
    ["Length", formatDurationMs(track.durationMs) || "Unknown"],
    ["Source", source ?? track.source],
  ];

  return (
    <Dialog title="Song info" onClose={songInfo.close}>
      <div className="flex gap-4">
        <TrackArtwork track={track} size="large" className="w-28 shrink-0 rounded-lg shadow-lg shadow-black/40" />
        <div className="min-w-0">
          <p className="font-display text-lg font-semibold leading-tight">{track.title}</p>
          <p className="mt-1 text-sm text-muted">
            <ArtistLinks track={track} onOpen={songInfo.close} />
          </p>
        </div>
      </div>
      <dl className="mt-5 divide-y divide-line rounded-xl border border-line text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 px-3 py-2">
            <dt className="text-muted">{label}</dt>
            <dd className="min-w-0 truncate text-right" title={value}>
              {value}
            </dd>
          </div>
        ))}
        {track.sourceUrl && (
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-muted">Link</dt>
            <dd className="flex min-w-0 items-center gap-2">
              <span className="truncate text-xs text-muted" title={track.sourceUrl}>
                {track.sourceUrl}
              </span>
              <button type="button" onClick={() => void copyLink()} className="shrink-0 rounded-full bg-raised px-3 py-1 text-xs hover:bg-line">
                Copy
              </button>
            </dd>
          </div>
        )}
      </dl>
      <div className="mt-5 flex justify-end">
        <button type="button" onClick={songInfo.close} className="rounded-full px-4 py-2 text-sm text-muted hover:text-text">
          Close
        </button>
      </div>
    </Dialog>
  );
}
