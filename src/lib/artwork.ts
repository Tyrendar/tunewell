/** Which artwork size a spot on screen needs; the source decides what the URLs are. */
export type ArtworkSize = "small" | "large";

interface WithArtwork {
  artworkUrl: string | null;
  thumbnailUrl?: string | null;
}

/** The URL to show for a size, plus the other size to fall back on if it fails to load. */
export function artworkFor(track: WithArtwork, size: ArtworkSize): { url: string | null; fallback: string | null } {
  const small = track.thumbnailUrl ?? null;
  const large = track.artworkUrl ?? null;
  const [first, second] = size === "small" ? [small, large] : [large, small];
  const url = first ?? second;
  return { url, fallback: second && second !== url ? second : null };
}
