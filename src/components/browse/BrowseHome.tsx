import { useEffect, useState } from "react";
import { browseApi, countryName, deviceCountry, type GenreGroup } from "../../browse/browseApi";
import { PODCAST_TOPICS } from "../../browse/podcastTopics";
import { errorMessage } from "../../lib/errors";
import { useNavigate } from "../../navigation";
import type { PlaylistResult } from "../../sources/types";
import { Shelf } from "../home/Shelves";
import { PlaylistTile } from "../search/ResultTiles";
import { hueFromString } from "../ui/Artwork";
import { ColorTile, TileGrid } from "./ColorTile";

/** Chart playlists shown on the Search tab (the rest on the charts page). */
const CHART_TILES = 6;

/**
 * What the Search tab shows before a search (Android): the charts, music genres, podcasts
 * by category, and moods, each opening its popular playlists or shows.
 */
export function BrowseHome() {
  const navigate = useNavigate();
  const [groups, setGroups] = useState<GenreGroup[] | null>(null);
  const [charts, setCharts] = useState<PlaylistResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const local = deviceCountry();

  const load = () => {
    setError(null);
    browseApi.genres().then(setGroups, (e) => setError(errorMessage(e)));
    // The world's charts, then your country's when it has them.
    void browseApi.charts("ZZ").then(
      async (world) => {
        let mine: PlaylistResult[] = [];
        if (local && local !== "ZZ" && world.countries.includes(local)) {
          mine = await browseApi.charts(local).then((c) => c.playlists, () => []);
        }
        setCharts([...mine, ...world.playlists].slice(0, CHART_TILES));
      },
      () => setCharts([]),
    );
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps -- once

  const genres = groups?.find((g) => /genre/i.test(g.title)) ?? null;
  const others = groups?.filter((g) => g !== genres) ?? [];
  const openGenre = (id: string, title: string) => navigate("browse", { page: "genre", id, title });

  return (
    <div className="space-y-10 pb-8">
      {charts === null ? (
        <TilesSkeleton title="Charts" />
      ) : (
        charts.length > 0 && (
          <Shelf
            title="Charts"
            subtitle={local && local !== "ZZ" ? `${countryName(local)} and the world` : "What's popular in the world"}
            action={
              <button type="button" onClick={() => navigate("browse", { page: "charts", id: local ?? "ZZ", title: "Charts" })} className="text-sm text-muted hover:text-text">
                See all
              </button>
            }
          >
            {charts.map((p) => <PlaylistTile key={p.id} playlist={p} label="Chart" />)}
          </Shelf>
        )
      )}

      <section aria-labelledby="browse-genres" className="space-y-3">
        <h2 id="browse-genres" className="font-display text-xl font-medium">Music genres</h2>
        {genres ? (
          <TileGrid label="Music genres">
            {genres.items.map((g) => <ColorTile key={g.id} title={g.title} color={g.color} onClick={() => openGenre(g.id, g.title)} />)}
          </TileGrid>
        ) : error ? (
          <p className="text-sm text-muted">
            Couldn't load genres: {error}{" "}
            <button type="button" onClick={load} className="font-medium text-text underline">Try again</button>
          </p>
        ) : (
          <GridSkeleton />
        )}
      </section>

      <section aria-labelledby="browse-podcasts" className="space-y-3">
        <h2 id="browse-podcasts" className="font-display text-xl font-medium">Podcasts</h2>
        <TileGrid label="Podcast categories">
          <ColorTile title="Popular podcasts" color="#5b21b6" onClick={() => navigate("browse", { page: "podcasts", id: "", title: "Popular podcasts" })} />
          {PODCAST_TOPICS.map((t) => (
            <ColorTile key={t.id} title={t.title} color={t.color} onClick={() => navigate("browse", { page: "podcasts", id: t.id, title: t.title })} />
          ))}
        </TileGrid>
      </section>

      {others.map((g) => (
        <section key={g.title} aria-label={g.title} className="space-y-3">
          <h2 className="font-display text-xl font-medium">{g.title}</h2>
          <TileGrid label={g.title}>
            {g.items.map((m) => <ColorTile key={m.id} title={m.title} color={m.color} hue={hueFromString(m.id)} onClick={() => openGenre(m.id, m.title)} />)}
          </TileGrid>
        </section>
      ))}
    </div>
  );
}

export function GridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <ul aria-hidden="true" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: count }, (_, i) => <li key={i} className="h-20 animate-pulse rounded-lg bg-raised" />)}
    </ul>
  );
}

export function TilesSkeleton({ title }: { title: string }) {
  return (
    <Shelf title={title}>
      {Array.from({ length: 4 }, (_, i) => (
        <li key={i} className="w-40 shrink-0 p-2" aria-hidden="true">
          <div className="aspect-square w-full animate-pulse rounded-lg bg-raised" />
          <div className="mt-3 h-3 w-3/4 animate-pulse rounded bg-raised" />
        </li>
      ))}
    </Shelf>
  );
}
