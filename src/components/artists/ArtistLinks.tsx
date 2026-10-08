import { Fragment } from "react";
import { artistRefsOf } from "../../artists/artistStore";
import { useNavigate } from "../../navigation";
import type { ArtistRef } from "../../sources/types";

interface ArtistLinksProps {
  track: { artist: string | null; artistRefs?: ArtistRef[] };
  className?: string;
  /** In lists (rows navigated with arrow keys) links stay out of the Tab order; the menu has "Go to". */
  focusable?: boolean;
  /** Called after opening an artist (e.g. to close the dialog the link is in). */
  onOpen?: () => void;
}

/** A song's artists, each a link to their page ("Daft Punk, Pharrell Williams" = two links). */
export function ArtistLinks({ track, className = "", focusable = true, onOpen }: ArtistLinksProps) {
  const navigate = useNavigate();
  const refs = artistRefsOf(track);
  if (refs.length === 0) return <span className={className}>Unknown artist</span>;
  return (
    <span className={className}>
      {refs.map((ref, i) => (
        <Fragment key={`${ref.id ?? ref.name}-${i}`}>
          {i > 0 && ", "}
          <button
            type="button"
            tabIndex={focusable ? 0 : -1}
            onClick={(e) => {
              e.stopPropagation(); // don't also select / play the row
              navigate("artist", ref);
              onOpen?.();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className="hover:text-text hover:underline focus-visible:underline"
          >
            {ref.name}
          </button>
        </Fragment>
      ))}
    </span>
  );
}
