import { useNavigate } from "../../navigation";
import type { ArtistSummary, PlaylistResult, Release } from "../../sources/types";
import { ArtistLinks } from "../artists/ArtistLinks";
import { TrackArtwork } from "../ui/Artwork";

const TILE = "w-full rounded-xl p-2 text-left transition-colors hover:bg-raised focus-visible:bg-raised";

export function ArtistTile({ artist }: { artist: ArtistSummary }) {
  const navigate = useNavigate();
  return (
    <li className="w-40 shrink-0">
      <button type="button" className={`${TILE} text-center`} onClick={() => navigate("artist", { name: artist.name, id: artist.id })}>
        <TrackArtwork track={{ sourceId: artist.id, artworkUrl: artist.artworkUrl }} size="large" className="w-full rounded-full" />
        <span className="mt-3 block truncate text-sm font-medium">{artist.name}</span>
        <span className="block text-xs text-muted">Artist</span>
      </button>
    </li>
  );
}

export function PlaylistTile({ playlist }: { playlist: PlaylistResult }) {
  const navigate = useNavigate();
  const details = [playlist.author, playlist.trackCount !== null ? `${playlist.trackCount} songs` : null].filter(Boolean).join(", ");
  return (
    <li className="w-40 shrink-0">
      <button type="button" className={TILE} onClick={() => navigate("collection", { kind: "playlist", id: playlist.id, title: playlist.title })}>
        <TrackArtwork track={{ sourceId: playlist.id, artworkUrl: playlist.artworkUrl }} size="large" className="w-full rounded-lg" />
        <span className="mt-3 block truncate text-sm font-medium">{playlist.title}</span>
        <span className="block truncate text-xs text-muted">{details || "Playlist"}</span>
      </button>
    </li>
  );
}

export function AlbumTile({ album }: { album: Release }) {
  const navigate = useNavigate();
  return (
    <li className="w-40 shrink-0 rounded-xl p-2 transition-colors hover:bg-raised">
      <button type="button" className="block w-full text-left" onClick={() => navigate("collection", { kind: "album", id: album.id, title: album.title })}>
        <TrackArtwork track={{ sourceId: album.id, artworkUrl: album.artworkUrl }} size="large" className="w-full rounded-lg" />
        <span className="mt-3 block truncate text-sm font-medium">{album.title}</span>
      </button>
      <p className="truncate text-xs text-muted">
        {album.artistRefs && album.artistRefs.length > 0 && <ArtistLinks track={{ artist: null, artistRefs: album.artistRefs }} />}
        {[album.kind, album.year].some(Boolean) && <span>{`${album.artistRefs?.length ? ", " : ""}${[album.kind, album.year].filter(Boolean).join(" ")}`}</span>}
      </p>
    </li>
  );
}
