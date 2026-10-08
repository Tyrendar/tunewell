import { hueFromString } from "../ui/Artwork";
import { NoteIcon } from "../ui/icons";

interface PlaylistCoverProps {
  name: string;
  urls: string[];
  /** The playlist's own cover (imported playlists), preferred over the mosaic. */
  coverUrl?: string | null;
  className?: string;
}

/** Four artworks as a 2x2 mosaic; fewer: the first one; none: a generated tile. */
export function PlaylistCover({ name, urls, coverUrl, className = "" }: PlaylistCoverProps) {
  if (coverUrl) urls = [coverUrl];
  if (urls.length >= 4) {
    return (
      <div className={`grid aspect-square grid-cols-2 overflow-hidden ${className}`} aria-hidden="true">
        {urls.slice(0, 4).map((u) => (
          <img key={u} src={u} alt="" draggable={false} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        ))}
      </div>
    );
  }
  if (urls.length > 0) {
    return (
      <img
        src={urls[0]}
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        className={`aspect-square object-cover ${className}`}
      />
    );
  }
  const hue = hueFromString(name);
  return (
    <div
      aria-hidden="true"
      className={`flex aspect-square items-center justify-center text-white/70 ${className}`}
      style={{ background: `linear-gradient(135deg, hsl(${hue} 45% 42%), hsl(${(hue + 50) % 360} 40% 22%))` }}
    >
      <NoteIcon size={28} />
    </div>
  );
}
