import { useEffect, useState, type ReactNode } from "react";
import { browseApi, countryName, type Charts, type GenrePage, type PodcastShow } from "../browse/browseApi";
import { PODCAST_TOPICS } from "../browse/podcastTopics";
import { GridSkeleton, TilesSkeleton } from "../components/browse/BrowseHome";
import { Shelf } from "../components/home/Shelves";
import { AlbumTile, PlaylistTile } from "../components/search/ResultTiles";
import { TrackArtwork } from "../components/ui/Artwork";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, ChevronLeftIcon } from "../components/ui/icons";
import { errorMessage } from "../lib/errors";
import { useNavigate, type BrowseRef, type ViewProps } from "../navigation";

type Loading<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "error"; error: string };

/** Loads `fetch()` again whenever `key` changes; `retry` loads it again. */
function useLoad<T>(key: string, fetch: () => Promise<T>): [Loading<T>, () => void] {
  const [state, setState] = useState<Loading<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState({ status: "loading" });
    fetch().then(
      (data) => current && setState({ status: "ready", data }),
      (e) => current && setState({ status: "error", error: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps -- `fetch` follows `key`
  return [state, () => setAttempt((a) => a + 1)];
}

/** A page of the Search tab's browsing (Android): a genre or mood, the charts, or podcasts. */
export function BrowseView({ browse, onNavigate }: ViewProps) {
  if (!browse) return null;
  return (
    <div className="pb-8">
      <button type="button" onClick={() => onNavigate("search")} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ChevronLeftIcon size={16} /> Search
      </button>
      {browse.page === "genre" && <GenreBrowse key={browse.id} target={browse} />}
      {browse.page === "charts" && <ChartsBrowse key={browse.id} target={browse} />}
      {browse.page === "podcasts" && <PodcastsBrowse key={browse.id} target={browse} />}
    </div>
  );
}

function Title({ children, subtitle }: { children: ReactNode; subtitle?: string }) {
  return (
    <header className="mb-6">
      <h1 className="font-display text-4xl font-semibold tracking-tight">{children}</h1>
      {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
    </header>
  );
}

function Failed({ what, error, retry }: { what: string; error: string; retry: () => void }) {
  return (
    <EmptyState
      icon={AlertIcon}
      title={`Couldn't load ${what}`}
      action={
        <button type="button" onClick={retry} className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink">
          Try again
        </button>
      }
    >
      {error}
    </EmptyState>
  );
}

/** A genre or mood: YouTube Music's playlists for it first, then people's, then albums. */
function GenreBrowse({ target }: { target: BrowseRef }) {
  const [state, retry] = useLoad<GenrePage>(target.id, () => browseApi.genre(target.id));
  return (
    <>
      <Title subtitle="Popular playlists and albums">{target.title}</Title>
      {state.status === "loading" && <TilesSkeleton title="Playlists" />}
      {state.status === "error" && <Failed what={target.title} error={state.error} retry={retry} />}
      {state.status === "ready" && (
        <div className="space-y-10">
          {state.data.shelves.length === 0 && <p className="text-sm text-muted">Nothing to show for {target.title} right now.</p>}
          {state.data.shelves.map((s) => (
            <Shelf key={s.title} title={s.title || "Playlists"}>
              {s.playlists.map((p) => <PlaylistTile key={p.id} playlist={p} />)}
              {s.albums.map((a) => <AlbumTile key={a.id} album={a} />)}
            </Shelf>
          ))}
        </div>
      )}
    </>
  );
}

/** The charts of the world or a country: chart playlists and the top artists. */
function ChartsBrowse({ target }: { target: BrowseRef }) {
  const [country, setCountry] = useState(target.id || "ZZ");
  const [state, retry] = useLoad<Charts>(country, () => browseApi.charts(country));
  const countries = state.status === "ready" ? state.data.countries : [country];
  const options = [...new Set(["ZZ", ...countries])].sort((a, b) => (a === "ZZ" ? -1 : b === "ZZ" ? 1 : countryName(a).localeCompare(countryName(b))));
  const navigate = useNavigate();

  return (
    <>
      <Title subtitle="What's popular, updated daily">Charts</Title>
      <label className="mb-8 flex items-center gap-3 text-sm">
        <span className="text-muted">Country</span>
        <select
          value={country}
          onChange={(e) => setCountry(e.target.value)}
          className="rounded-full border border-line bg-raised px-4 py-2 text-sm text-text focus:border-brass focus:outline-none"
        >
          {options.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
        </select>
      </label>
      {state.status === "loading" && <TilesSkeleton title="Top songs and videos" />}
      {state.status === "error" && <Failed what="the charts" error={state.error} retry={retry} />}
      {state.status === "ready" && (
        <div className="space-y-10">
          {state.data.playlists.length > 0 && (
            <section aria-label="Chart playlists">
              <h2 className="mb-3 font-display text-xl font-medium">Top songs and videos</h2>
              <ul className="-mx-2 grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-5 [&>li]:w-auto">
                {state.data.playlists.map((p) => <PlaylistTile key={p.id} playlist={p} label="Chart" />)}
              </ul>
            </section>
          )}
          {state.data.artists.length > 0 && (
            <section aria-labelledby="chart-artists">
              <h2 id="chart-artists" className="mb-3 font-display text-xl font-medium">Top artists</h2>
              <ol className="space-y-1">
                {state.data.artists.map((a, i) => (
                  <li key={a.id}>
                    <button
                      type="button"
                      onClick={() => navigate("artist", { name: a.name, id: a.id })}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised"
                    >
                      <span className="w-6 shrink-0 text-right text-sm font-semibold tabular-nums text-muted">{a.rank ?? i + 1}</span>
                      <Trend trend={a.trend} />
                      <TrackArtwork track={{ sourceId: a.id, artworkUrl: a.artworkUrl }} size="small" className="h-11 w-11 shrink-0 rounded-full" />
                      <span className="min-w-0 truncate text-sm font-medium">{a.name}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </>
  );
}

function Trend({ trend }: { trend: Charts["artists"][number]["trend"] }) {
  if (trend === "up") return <span className="w-3 text-xs text-emerald-500" aria-label="Rising">▲</span>;
  if (trend === "down") return <span className="w-3 text-xs text-danger" aria-label="Falling">▼</span>;
  return <span className="w-3 text-xs text-muted" aria-label="No change">–</span>;
}

/** Podcast shows: YouTube Music's popular ones, or a category's. */
function PodcastsBrowse({ target }: { target: BrowseRef }) {
  const topic = PODCAST_TOPICS.find((t) => t.id === target.id);
  const [state, retry] = useLoad<PodcastShow[]>(target.id, () => browseApi.podcasts(topic));
  return (
    <>
      <Title subtitle={topic ? "Popular podcasts in this category" : "What people are listening to"}>{target.title}</Title>
      {state.status === "loading" && <GridSkeleton count={6} />}
      {state.status === "error" && <Failed what="podcasts" error={state.error} retry={retry} />}
      {state.status === "ready" &&
        (state.data.length === 0 ? (
          <p className="text-sm text-muted">No podcasts found right now.</p>
        ) : (
          <ul aria-label="Podcasts" className="-mx-2 grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-5 [&>li]:w-auto">
            {state.data.map((p) => <PlaylistTile key={p.id} playlist={p} label="Podcast" />)}
          </ul>
        ))}
    </>
  );
}
