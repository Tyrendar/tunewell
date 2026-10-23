import { useState } from "react";
import { hueFromString } from "../ui/Artwork";
import { NoteIcon } from "../ui/icons";

interface PlaylistCoverProps {
  name: string;
  urls: string[];
  /** The playlist's own cover (imported playlists), preferred over the mosaic. */
  coverUrl?: string | null;
  className?: string;
}

/**
 * Four artworks as a 2x2 mosaic; fewer: the first one; none: a generated tile. Artwork that
 * doesn't load (offline, removed) is left out, so a broken image never shows.
 */
export function PlaylistCover({ name, urls, coverUrl, className = "" }: PlaylistCoverProps) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const fail = (url: string) => setFailed((f) => new Set(f).add(url));
  urls = (coverUrl && !failed.has(coverUrl) ? [coverUrl] : urls).filter((u) => !failed.has(u));
  const hue = hueFromString(name);
  const shown = urls.length >= 4 ? urls.slice(0, 4) : urls.slice(0, 1);
  // The generated tile is always underneath: artwork still on its way (or blank) shows it too.
  return (
    <div
      aria-hidden="true"
      className={`relative flex aspect-square items-center justify-center overflow-hidden text-white/70 ${className}`}
      style={{ background: `linear-gradient(135deg, hsl(${hue} 45% 42%), hsl(${(hue + 50) % 360} 40% 22%))` }}
    >
      <NoteIcon size={28} />
      {shown.length > 0 && (
        <div className={`absolute inset-0 ${shown.length === 4 ? "grid grid-cols-2" : ""}`}>
          {shown.map((u) => (
            <img key={u} src={u} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => fail(u)} className="h-full w-full object-cover" />
          ))}
        </div>
      )}
    </div>
  );
}
