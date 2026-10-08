import { useState } from "react";
import { artworkFor, type ArtworkSize } from "../../lib/artwork";

interface ArtworkProps {
  url: string | null;
  /** Tried if `url` fails to load. */
  fallbackUrl?: string | null;
  /** Hue (0–360) for the placeholder; use hueFromString(id) for real tracks. */
  hue: number;
  alt: string;
  className?: string;
}

/**
 * Square artwork. If the image fails to load (offline, expired URL) it tries the
 * fallback, then shows a generated gradient tile.
 */
export function Artwork({ url, fallbackUrl = null, hue, alt, className = "" }: ArtworkProps) {
  // Remember which URLs failed, so new URLs get a fresh attempt.
  const [failed, setFailed] = useState<string[]>([]);
  const src = [url, fallbackUrl].find((u): u is string => !!u && !failed.includes(u));

  if (src) {
    return (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => setFailed((f) => [...f, src])}
        className={`aspect-square bg-raised object-cover ${className}`}
      />
    );
  }
  return (
    <div
      role="img"
      aria-label={alt}
      className={`aspect-square ${className}`}
      style={{
        background: `radial-gradient(circle at 30% 25%, hsl(${hue} 70% 62%), hsl(${(hue + 40) % 360} 55% 32%) 70%)`,
      }}
    />
  );
}

interface TrackArtworkProps {
  track: { sourceId: string; artworkUrl: string | null; thumbnailUrl?: string | null };
  size: ArtworkSize;
  alt?: string;
  className?: string;
}

/** A track's artwork at the size this spot needs. */
export function TrackArtwork({ track, size, alt = "", className = "" }: TrackArtworkProps) {
  const { url, fallback } = artworkFor(track, size);
  return <Artwork url={url} fallbackUrl={fallback} hue={hueFromString(track.sourceId)} alt={alt} className={className} />;
}

/** Stable hue for a string (e.g. a track id), so placeholders don't change between renders. */
export function hueFromString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(hash) % 360;
}
