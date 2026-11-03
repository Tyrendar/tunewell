import { useEffect } from "react";
import { recentlyPlayed, useRecentlyPlayed, type RecentItem } from "../../home/recentlyPlayed";
import { useNavigate, type ViewId, type NavigateTarget } from "../../navigation";
import { playlistsStore, usePlaylistsState } from "../../playlists/usePlaylists";
import { PlaylistCover } from "../playlists/PlaylistCover";
import { TrackArtwork } from "../ui/Artwork";

/** Tiles shown (two to a row, as at the top of Spotify's Home). */
const TILES = 8;

interface Tile {
  key: string;
  title: string;
  artworkUrls: string[];
  round: boolean;
  playedAt: number;
  go: [ViewId, NavigateTarget?];
}

function tileOf(item: RecentItem): Tile {
  const base = { key: `${item.kind}:${item.id}`, title: item.title, artworkUrls: item.artworkUrls, playedAt: item.playedAt, round: false };
  switch (item.kind) {
    case "collection":
      return { ...base, go: ["collection", { kind: item.collection, id: item.id, title: item.title }] };
    case "mix":
      return { ...base, go: ["mix", { mixId: item.id }] };
    case "artist":
      return { ...base, round: true, go: ["artist", { name: item.title, id: item.id }] };
    case "channel":
      return { ...base, round: true, go: ["channel", { channelId: item.id, name: item.title }] };
    case "favorites":
      return { ...base, go: ["favorites"] };
  }
}

/** Home (Android): what you played lately, playlists, albums, mixes, artists, as compact tiles. */
export function RecentGrid() {
  const navigate = useNavigate();
  const recent = useRecentlyPlayed();
  const playlists = usePlaylistsState().list.playlists;
  useEffect(() => {
    void recentlyPlayed.load();
    void playlistsStore.loadList();
  }, []);

  const yours: Tile[] = playlists
    .filter((p) => p.lastPlayedAt)
    .map((p) => ({ key: `playlist:${p.id}`, title: p.name, artworkUrls: p.coverUrl ? [p.coverUrl] : p.coverUrls, round: false, playedAt: p.lastPlayedAt!, go: ["playlists", p.id] }));
  const tiles = [...yours, ...recent.map(tileOf)].sort((a, b) => b.playedAt - a.playedAt).slice(0, TILES);
  if (tiles.length < 2) return null;

  return (
    <section aria-label="Played lately">
      <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {tiles.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              onClick={() => navigate(...t.go)}
              className="flex h-14 w-full items-center gap-3 overflow-hidden rounded-md bg-raised pr-2 text-left transition-colors hover:bg-line active:bg-line"
            >
              {t.round ? (
                <TrackArtwork track={{ sourceId: t.key, artworkUrl: t.artworkUrls[0] ?? null }} size="small" className="ml-1 h-12 w-12 shrink-0 rounded-full" />
              ) : (
                <PlaylistCover name={t.title} urls={t.artworkUrls} className="h-14 w-14 shrink-0" />
              )}
              <span className="line-clamp-2 min-w-0 text-[13px] font-semibold leading-tight">{t.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
