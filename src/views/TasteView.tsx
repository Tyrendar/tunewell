import { useEffect, useMemo, useState } from "react";
import { artistApi } from "../artists/artistStore";
import { followStore, useFollowing } from "../artists/followStore";
import { browseApi, deviceCountry } from "../browse/browseApi";
import { TrackArtwork } from "../components/ui/Artwork";
import { PageHeader } from "../components/ui/PageHeader";
import { SearchIcon } from "../components/ui/icons";
import { errorMessage } from "../lib/errors";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { artistKey } from "../recommendations/profile";
import { recommendationsStore } from "../recommendations/store";
import { musicSource, type ArtistSummary } from "../sources";
import { GENRE_CHOICES } from "../taste/genreChoices";
import { likedGenres, useLikedGenres } from "../taste/likedGenres";

/** Suggested artists shown at most. */
const SUGGESTIONS = 24;
/** Wait this long after typing before searching. */
const SEARCH_DELAY_MS = 400;

/** Names from each genre in turn (the first artist of each, then the second...), without repeats. */
export function interleave(lists: string[][], limit: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length && !out.includes(l[i]) && out.length < limit) out.push(l[i]);
  }
  return out;
}

/**
 * "Your taste" (Android): genres you like and artists to follow, as on a new music app's
 * first run. Both count toward your recommendations along with what you play.
 */
export function TasteView({ onNavigate }: ViewProps) {
  const liked = useLikedGenres();
  const following = useFollowing();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<ArtistSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [suggested, setSuggested] = useState<ArtistSummary[] | null>(null);
  /** Artists liked here: their related artists are suggested first (newest first). */
  const [related, setRelated] = useState<ArtistSummary[]>([]);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    void likedGenres.load();
    void followStore.load();
  }, []);

  // Suggestions: well-known artists of the genres you like, else what's popular where you are.
  const genreKey = liked.map((g) => g.tag).join("|");
  useEffect(() => {
    let current = true;
    const names = interleave(GENRE_CHOICES.filter((c) => liked.some((g) => g.tag === c.tag)).map((c) => c.artists), SUGGESTIONS);
    const load = names.length > 0 ? browseApi.artists(names) : browseApi.charts(deviceCountry() ?? "ZZ").then((c) => c.artists.slice(0, SUGGESTIONS));
    load.then(
      (artists) => current && setSuggested(artists),
      () => current && setSuggested([]),
    );
    return () => {
      current = false;
    };
  }, [genreKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the genres are the key

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setFound(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      setSearching(true);
      (musicSource.searchAll ? musicSource.searchAll(q).then((r) => r.artists) : Promise.resolve([])).then(
        (artists) => current && setFound(artists),
        (e) => current && (setFound([]), toast.show(`Couldn't search: ${errorMessage(e)}`)),
      ).finally(() => current && setSearching(false));
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  const followedIds = useMemo(() => new Set(following.artists.map((a) => a.id)), [following.artists]);
  // By name too: the same artist can come back with another id (another of their channels).
  const followedNames = useMemo(() => new Set(following.artists.map((a) => artistKey(a.name))), [following.artists]);

  const toggleArtist = async (a: ArtistSummary) => {
    if (busy.has(a.id)) return;
    setBusy((b) => new Set(b).add(a.id));
    setChanged(true);
    try {
      if (followedIds.has(a.id)) {
        await followStore.unfollow(a.id);
      } else {
        const page = await artistApi.get(a.id);
        await followStore.follow(page);
        // Like Spotify's first run: artists like the one you just picked come up next.
        setRelated((r) => [...page.related, ...r].filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i).slice(0, SUGGESTIONS));
      }
    } catch (e) {
      toast.show(`Couldn't follow ${a.name}: ${errorMessage(e)}`);
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(a.id);
        return next;
      });
    }
  };

  const done = () => {
    if (changed) void recommendationsStore.refresh();
    onNavigate("home");
  };

  // Followed artists first (so they can be taken back), then related ones, then the suggestions.
  const followedTiles: ArtistSummary[] = following.artists.map((a) => ({ id: a.id, name: a.name, artworkUrl: a.artworkUrl }));
  const suggestions = [...related, ...(suggested ?? [])].filter((a, i, all) => !followedIds.has(a.id) && !followedNames.has(artistKey(a.name)) && all.findIndex((x) => x.id === a.id) === i);

  return (
    <div className="space-y-8 pb-24">
      <PageHeader title="Your taste">
        <button type="button" onClick={done} className="rounded-full bg-brass px-5 py-2 text-sm font-semibold text-brass-ink">
          Done
        </button>
      </PageHeader>
      <p className="-mt-4 text-sm text-muted">Pick genres you like and artists to follow. Recommendations use them along with what you play.</p>

      <section aria-labelledby="taste-genres" className="space-y-3">
        <h2 id="taste-genres" className="font-display text-xl font-medium">Genres you like</h2>
        <div className="flex flex-wrap gap-2">
          {GENRE_CHOICES.map((g) => {
            const on = liked.some((l) => l.tag === g.tag);
            return (
              <button
                key={g.tag}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setChanged(true);
                  void likedGenres.toggle({ tag: g.tag, kind: g.kind });
                }}
                className={`rounded-full border px-4 py-2 text-sm font-medium transition-colors
                  ${on ? "border-brass bg-brass text-brass-ink" : "border-line bg-raised text-text hover:bg-line"}`}
              >
                {on && <span aria-hidden="true">✓ </span>}
                {g.label}
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="taste-artists" className="space-y-4">
        <h2 id="taste-artists" className="font-display text-xl font-medium">Artists to follow</h2>
        <label className="relative block max-w-xl">
          <span className="sr-only">Find an artist</span>
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted">
            <SearchIcon size={18} />
          </span>
          <input
            type="search"
            value={query}
            spellCheck={false}
            placeholder="Find an artist"
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-full border border-line bg-raised py-3 pl-11 pr-4 text-sm placeholder:text-muted focus:border-brass focus:outline-none"
          />
        </label>

        {found !== null ? (
          <ArtistGrid label="Artists found" artists={found} followed={followedIds} busy={busy} onToggle={toggleArtist}
            empty={searching ? "Searching…" : `No artists found for "${query.trim()}".`} />
        ) : (
          <>
            {followedTiles.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium text-muted">Following ({followedTiles.length})</h3>
                <ArtistGrid label="Artists you follow" artists={followedTiles} followed={followedIds} busy={busy} onToggle={toggleArtist} />
              </div>
            )}
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-muted">{liked.length > 0 ? "Suggested for the genres you like" : "Popular now"}</h3>
              {suggested === null ? (
                <ArtistGrid label="Suggested artists" artists={[]} followed={followedIds} busy={busy} onToggle={toggleArtist} loading />
              ) : (
                <ArtistGrid label="Suggested artists" artists={suggestions} followed={followedIds} busy={busy} onToggle={toggleArtist}
                  empty="No suggestions right now. Search for an artist above." />
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function ArtistGrid({ label, artists, followed, busy, onToggle, empty, loading }: {
  label: string;
  artists: ArtistSummary[];
  followed: ReadonlySet<string>;
  busy: ReadonlySet<string>;
  onToggle: (a: ArtistSummary) => void;
  empty?: string;
  loading?: boolean;
}) {
  if (loading) {
    return (
      <ul aria-hidden="true" className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i}>
            <div className="aspect-square w-full animate-pulse rounded-full bg-raised" />
            <div className="mx-auto mt-2 h-3 w-2/3 animate-pulse rounded bg-raised" />
          </li>
        ))}
      </ul>
    );
  }
  if (artists.length === 0) return empty ? <p className="text-sm text-muted">{empty}</p> : null;
  return (
    <ul aria-label={label} className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6">
      {artists.map((a) => {
        const on = followed.has(a.id);
        return (
          <li key={a.id}>
            <button
              type="button"
              aria-pressed={on}
              aria-label={`Follow ${a.name}`}
              aria-busy={busy.has(a.id)}
              onClick={() => onToggle(a)}
              className="w-full text-center"
            >
              <span className="relative block">
                <TrackArtwork track={{ sourceId: a.id, artworkUrl: a.artworkUrl }} size="large"
                  className={`w-full rounded-full transition-opacity ${busy.has(a.id) ? "opacity-50" : ""} ${on ? "ring-4 ring-brass" : ""}`} />
                {on && (
                  <span aria-hidden="true" className="absolute bottom-0 right-0 flex h-7 w-7 items-center justify-center rounded-full bg-brass text-sm font-bold text-brass-ink">
                    ✓
                  </span>
                )}
              </span>
              <span className="mt-2 block truncate text-sm font-medium">{a.name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
