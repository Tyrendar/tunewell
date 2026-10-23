import { favoriteKey } from "../../favorites/favoritesStore";
import { favoritesStore, useFavoritesState } from "../../favorites/useFavorites";
import { platform } from "../../platform";
import type { SourceTrack } from "../../sources";
import { HeartIcon } from "./icons";

interface FavoriteButtonProps {
  track: SourceTrack;
  size?: number;
  /** Extra classes, e.g. to show only on row hover when not a favorite. */
  className?: string;
}

/** Heart toggle; filled brass when the song is a favorite. */
export function FavoriteButton({ track, size = 16, className = "" }: FavoriteButtonProps) {
  const on = useFavoritesState().keys.has(favoriteKey(track));
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={on}
      aria-label={on ? `Remove ${track.title} from favorites` : `Add ${track.title} to favorites`}
      title={on ? "Remove from favorites" : "Add to favorites"}
      onClick={(e) => {
        e.stopPropagation();
        void favoritesStore.toggle(track);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      data-favorite={on}
      // Phones: a finger-sized (44px) target around the small heart.
      className={`inline-flex items-center justify-center rounded-full transition-colors ${platform.isTouch ? "h-11 w-11" : "p-1"}
        ${on ? "text-brass" : "text-muted hover:text-text"} ${className}`}
    >
      <HeartIcon size={size} fill={on ? "currentColor" : "none"} />
    </button>
  );
}
