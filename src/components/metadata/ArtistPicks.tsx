import type { ArtistSummary } from "../../sources/types";
import { explainPick, sharedTags } from "../../metadata/discovery";
import { metadataStore, styleOf, useMetadata } from "../../metadata/store";
import { tagLabel } from "../../metadata/tags";
import { useDiscovery } from "../../metadata/useDiscovery";
import { artistKey } from "../../recommendations/profile";
import type { ViewProps } from "../../navigation";
import { Shelf } from "../home/Shelves";
import { TrackArtwork } from "../ui/Artwork";

/** A round tile for an artist without a picture: their initials on a colour from their name. */
function Initials({ name, className = "" }: { name: string; className?: string }) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join("")
    .toUpperCase();
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span
      aria-hidden="true"
      className={`flex aspect-square items-center justify-center rounded-full font-display text-2xl font-semibold text-white ${className}`}
      style={{ background: `linear-gradient(135deg, hsl(${hue} 45% 38%), hsl(${(hue + 40) % 360} 50% 26%))` }}
    >
      {letters}
    </span>
  );
}

/**
 * Home (Android): "Artists for you", similar to the ones you play and in genres you like,
 * each with why.
 */
export function ArtistsForYouShelf({ onNavigate }: Pick<ViewProps, "onNavigate">) {
  const { picks } = useDiscovery(12);
  if (picks.length === 0) return null;
  return (
    <Shelf title="Artists for you" subtitle="Similar to artists you play, in genres you like">
      {picks.map((p) => (
        <li key={p.key} className="w-40 shrink-0 rounded-xl p-2 transition-colors hover:bg-raised">
          <button type="button" onClick={() => onNavigate("artist", { name: p.name, id: null })} className="block w-full text-left">
            <Initials name={p.name} className="w-full" />
            <span className="mt-2 block truncate text-sm font-medium">{p.name}</span>
            <span className="line-clamp-2 text-xs text-muted">{explainPick(p, tagLabel)}</span>
          </button>
        </li>
      ))}
    </Shelf>
  );
}

/**
 * Artist page (Android): their similar artists from Last.fm, most alike first, each with what
 * the two share and whether you play them. Pictures come from the source's own similar
 * artists where the names match.
 */
export function SimilarArtists({ name, related, onNavigate }: { name: string; related: ArtistSummary[] } & Pick<ViewProps, "onNavigate">) {
  const meta = useMetadata();
  const { taste } = useDiscovery(0);
  const similar = meta.byKey.get(artistKey(name))?.similar ?? [];
  if (similar.length === 0) return null;
  const mine = metadataStore.tagsOf(name);
  const pictures = new Map(related.map((r) => [artistKey(r.name), r]));
  return (
    <section aria-label="Similar artists">
      <h2 className="mb-3 font-display text-xl font-medium">Similar artists</h2>
      <ul className="divide-y divide-line">
        {similar.slice(0, 12).map((s) => {
          const theirs = metadataStore.tagsOf(s.name);
          const shared = sharedTags(mine, theirs).slice(0, 2).map(tagLabel);
          const picture = pictures.get(s.key);
          const liked = theirs.some((t) => (taste.get(t.tag)?.score ?? 0) >= 0.5);
          const detail = [
            `${Math.round(s.match * 100)}% alike`,
            shared.length > 0 ? `both ${shared.join(", ")}` : styleOf(theirs),
            liked ? "in genres you like" : null,
          ].filter(Boolean);
          return (
            <li key={s.key}>
              <button
                type="button"
                onClick={() => onNavigate("artist", { name: s.name, id: picture?.id ?? null })}
                className="flex min-h-14 w-full items-center gap-3 py-2 text-left active:bg-raised"
              >
                {picture ? (
                  <TrackArtwork track={{ sourceId: picture.id, artworkUrl: picture.artworkUrl }} size="small" className="w-12 shrink-0 rounded-full" />
                ) : (
                  <Initials name={s.name} className="w-12 shrink-0 text-base" />
                )}
                <span className="min-w-0">
                  <span className="block truncate text-base">{s.name}</span>
                  <span className="block truncate text-sm text-muted">{detail.join(" · ")}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
