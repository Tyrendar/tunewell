import type { ReactNode } from "react";

/** Channels of a "#rrggbb" color, 0..255. */
function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * The tile's background: the given color, darkened until white text on it reads well
 * (4.5:1). YouTube's genre colors are often light pastels.
 */
export function tileBackground(hex: string | null, fallbackHue = 260): string {
  let c = hex ? rgb(hex) : null;
  if (!c) return `hsl(${fallbackHue} 45% 32%)`;
  for (let i = 0; i < 20 && 1.05 / (luminance(c) + 0.05) < 4.5; i++) c = c.map((v) => Math.round(v * 0.88)) as [number, number, number];
  return `rgb(${c[0]} ${c[1]} ${c[2]})`;
}

/** A colored tile with a title, for a genre, mood or podcast topic (as in Spotify's "Browse all"). */
export function ColorTile({ title, color, hue, onClick }: { title: string; color: string | null; hue?: number; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        style={{ backgroundColor: tileBackground(color, hue) }}
        className="relative flex h-20 w-full items-start overflow-hidden rounded-lg p-3 text-left text-base font-semibold leading-tight text-white
          shadow-sm transition-transform active:scale-[0.97]"
      >
        <span className="line-clamp-2">{title}</span>
        {/* A soft corner shape, for depth (the tiles have no artwork). */}
        <span aria-hidden="true" className="absolute -bottom-6 -right-4 h-16 w-16 rotate-[25deg] rounded-lg bg-white/15" />
      </button>
    </li>
  );
}

/** Tiles two to a row on a phone, more on wider screens. */
export function TileGrid({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {children}
    </ul>
  );
}
