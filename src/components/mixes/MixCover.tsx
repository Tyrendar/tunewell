import type { Mix } from "../../mixes/build";
import { coverOf } from "../../home/recentlyPlayed";
import { PlaylistCover } from "../playlists/PlaylistCover";
import { hueFromString } from "../ui/Artwork";

/** Each kind of mix has its color, as Spotify's do (Daily Mixes one each). */
const HUES: Record<string, number> = { "discover-weekly": 190, "release-radar": 330, "on-repeat": 20, "daily-1": 150, "daily-2": 260, "daily-3": 40, "daily-4": 300 };
export const mixHue = (m: Pick<Mix, "id">) => HUES[m.id] ?? hueFromString(m.id);

/** A mix's cover: its songs' artwork, with its name on a band of its color. */
export function MixCover({ mix, className = "" }: { mix: Pick<Mix, "id" | "title" | "tracks">; className?: string }) {
  const hue = mixHue(mix);
  return (
    <div aria-hidden="true" className={`relative overflow-hidden ${className}`}>
      <PlaylistCover name={mix.title} urls={coverOf(mix.tracks)} className="w-full" />
      <div
        className="absolute inset-x-0 bottom-0 px-3 pb-2.5 pt-8"
        style={{ background: `linear-gradient(to top, hsl(${hue} 70% 28%) 55%, hsl(${hue} 70% 28% / 0))` }}
      >
        <span className="block text-[11px] font-semibold uppercase tracking-wider text-white/75">Tunewell</span>
        <span className="line-clamp-2 font-display text-base font-semibold leading-tight text-white">{mix.title}</span>
      </div>
      <div className="absolute inset-x-0 bottom-0 h-1" style={{ backgroundColor: `hsl(${hue} 80% 55%)` }} />
    </div>
  );
}
