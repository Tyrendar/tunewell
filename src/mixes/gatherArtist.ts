import { artistApi } from "../artists/artistStore";
import { tauriRecSource } from "../recommendations/store";
import type { ArtistPage, ArtistRef, SourceTrack } from "../sources/types";
import type { PickedArtist } from "./artistMix";

/** Their songs: popular ones, then their newest albums' when the popular ones are few. */
const ENOUGH_OWN = 20;
const ALBUMS = 2;
/** Playlists of their songs only: more of their releases, as nothing else fills it. */
const ALBUMS_ONLY_THEM = 6;
/** Radios of their best songs, and similar artists' popular songs. */
const RADIOS = 2;
const SIMILAR_ARTISTS = 4;
const SIMILAR_SONGS = 4;

export interface GatherDeps {
  page(ref: ArtistRef): Promise<ArtistPage>;
  album(id: string): Promise<SourceTrack[]>;
  similar(track: SourceTrack): Promise<SourceTrack[]>;
}

const defaults: GatherDeps = {
  page: async (ref) => artistApi.get(ref.id ?? (await artistApi.find(ref.name)).id),
  album: (id) => artistApi.album(id).then((a) => a.tracks),
  similar: (t) => tauriRecSource.similar(t),
};

/**
 * What an artist's playlist needs: their songs, and songs like theirs. Parts that fail are left out.
 * `onlyThem`: for a playlist of their songs only (more of their albums; no similar songs needed).
 */
export async function gatherArtist(ref: ArtistRef, deps: GatherDeps = defaults, onlyThem = false): Promise<PickedArtist> {
  const page = await deps.page(ref);
  let songs = [...page.popular];
  if (songs.length < ENOUGH_OWN || onlyThem) {
    const releases = [...page.albums, ...page.singles].slice(0, onlyThem ? ALBUMS_ONLY_THEM : ALBUMS);
    const albums = await Promise.all(releases.map((r) => deps.album(r.id).catch(() => [] as SourceTrack[])));
    songs = [...songs, ...albums.flat()];
  }
  if (onlyThem) return { name: page.name, songs, like: [] };
  const [radios, related] = await Promise.all([
    Promise.all(page.popular.slice(0, RADIOS).map((t) => deps.similar(t).catch(() => [] as SourceTrack[]))),
    Promise.all(page.related.slice(0, SIMILAR_ARTISTS).map((r) => deps.page({ name: r.name, id: r.id }).then((p) => p.popular.slice(0, SIMILAR_SONGS), () => [] as SourceTrack[]))),
  ]);
  return { name: page.name, songs, like: [...radios.flat(), ...related.flat()] };
}
