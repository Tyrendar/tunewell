import { invoke } from "@tauri-apps/api/core";
import { coverOf, recentlyPlayed } from "../home/recentlyPlayed";
import { useEffect, useState } from "react";
import { ArtistLinks } from "../components/artists/ArtistLinks";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, ChevronLeftIcon, PlayIcon, PlusIcon, ShuffleIcon } from "../components/ui/icons";
import { artistApi } from "../artists/artistStore";
import { browseApi, isPodcastId } from "../browse/browseApi";
import { importApi } from "../import/importApi";
import { youtubeImportSession } from "../import/youtubeImportSession";
import { errorMessage } from "../lib/errors";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { playlistsStore } from "../playlists/usePlaylists";
import { queue } from "../queue/useQueue";
import { toSourceError } from "../sources/tauriSource";
import type { ArtistRef, PlaylistPreview, SourceTrack } from "../sources/types";
import { buttonRow } from "../components/ui/buttonRow";
import { platform } from "../platform";
import { episodes, useEpisodes } from "../podcasts/episodes";
import { shows, useShows } from "../podcasts/shows";

interface Loaded {
  title: string;
  /** "Playlist" / "Album" / "Single"... */
  label: string;
  owner: string | null;
  artistRefs: ArtistRef[];
  artworkUrl: string | null;
  description: string | null;
  trackCount: number | null;
  tracks: SourceTrack[];
  truncated: boolean;
}

/** A public playlist or an album on the music source: browse and play it without importing. */
/** Android: where an episode got to ("Played", "12 min left"). */
const episodeLabel = (t: SourceTrack) => episodes.label(t);

/** Android: a podcast show can be saved to Shows, which lists its new episodes. */
function SaveShowButton({ id, data }: { id: string; data: Loaded }) {
  const saved = useShows().shows.some((s) => s.id === id);
  return (
    <button
      type="button"
      aria-pressed={saved}
      onClick={() =>
        saved
          ? void shows.remove(id)
          : void shows.save({ id, title: data.title, author: data.owner, artworkUrl: data.artworkUrl, description: data.description, trackCount: null, tracks: data.tracks, truncated: false })
      }
      className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium ${saved ? "border border-brass text-text" : "bg-raised hover:bg-line"}`}
    >
      {saved ? "Saved to Shows" : "Save show"}
    </button>
  );
}

export function CollectionView({ collection, onNavigate }: ViewProps) {
  const player = usePlayerState();
  useEpisodes(); // played marks follow along
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: Loaded | null; error: string | null }>({
    status: "loading", data: null, error: null,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = collection ? `${collection.kind}:${collection.id}` : "";

  const load = async () => {
    if (!collection) return;
    setState({ status: "loading", data: null, error: null });
    try {
      let data: Loaded;
      if (collection.kind === "playlist" && isPodcastId(collection.id)) {
        // A podcast show (browsed on Android): its episodes.
        const p = await browseApi.podcast(collection.id);
        data = { title: p.title, label: "Podcast", owner: p.author, artistRefs: [], artworkUrl: p.artworkUrl, description: p.description,
                 trackCount: null, tracks: p.tracks, truncated: false };
      } else if (collection.kind === "playlist") {
        const p = await invoke<PlaylistPreview>("source_get_playlist", { playlistId: collection.id }).catch((e) => {
          throw toSourceError(e);
        });
        data = { title: p.title, label: "Playlist", owner: p.author, artistRefs: [], artworkUrl: p.artworkUrl, description: p.description,
                 trackCount: p.trackCount, tracks: p.tracks, truncated: p.truncated };
      } else {
        const a = await artistApi.album(collection.id);
        data = { title: a.title, label: a.kind ?? "Album", owner: null, artistRefs: a.artistRefs, artworkUrl: a.artworkUrl, description: null,
                 trackCount: a.tracks.length, tracks: a.tracks, truncated: false };
      }
      setState({ status: "ready", data, error: null });
    } catch (e) {
      setState({ status: "error", data: null, error: errorMessage(e) });
    }
  };

  useEffect(() => {
    setSelected(null);
    void load();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- reload only for another collection

  if (!collection) return null;

  // Home lists it among what you played lately (Android).
  const played = (data: Loaded) =>
    void recentlyPlayed.played({
      kind: "collection", id: collection.id, collection: collection.kind, title: data.title,
      artworkUrls: data.artworkUrl ? [data.artworkUrl] : coverOf(data.tracks),
    });

  const save = async (data: Loaded) => {
    if (collection.kind === "playlist") {
      // Importing reads every song (not just the preview), with the usual review.
      // A podcast show's id is its playlist's with "MPSP" before it.
      void youtubeImportSession.start(`https://www.youtube.com/playlist?list=${collection.id.replace(/^MPSP/, "")}`);
      onNavigate("import-youtube");
      return;
    }
    setSaving(true);
    try {
      const previous = await importApi.previousImport("youtube", collection.id);
      if (previous) {
        toast.show(`${previous.name} is already in your playlists`);
        onNavigate("playlists", previous.id);
        return;
      }
      const saved = await importApi.importPlaylist({
        name: data.title,
        originSource: "youtube",
        originId: collection.id,
        entries: data.tracks.map((track) => ({ track, originId: track.sourceId })),
        replacePlaylistId: null,
        coverUrl: data.artworkUrl,
        description: null,
      });
      void playlistsStore.loadList();
      toast.show(`Saved ${data.title} to your playlists`);
      onNavigate("playlists", saved.id);
    } catch (e) {
      toast.show(`Couldn't save ${data.title}: ${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const back = (
    <button type="button" onClick={() => onNavigate("search")} className="mb-6 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
      <ChevronLeftIcon size={16} /> Search
    </button>
  );

  if (state.status === "error") {
    return (
      <>
        {back}
        <EmptyState
          icon={AlertIcon}
          title={`Couldn't open ${collection.title}`}
          action={
            <button type="button" onClick={() => void load()} className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink">
              Try again
            </button>
          }
        >
          {state.error}
        </EmptyState>
      </>
    );
  }

  const data = state.data;
  return (
    <div className="pb-8">
      {back}
      <header className="mb-8 flex flex-wrap items-end gap-6">
        <PlaylistCover name={data?.title ?? collection.title} urls={[]} coverUrl={data?.artworkUrl} className="w-40 rounded-xl shadow-2xl shadow-black/40" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-xs font-medium text-muted">{data?.label ?? (collection.kind === "album" ? "Album" : "Playlist")}</p>
          <h1 className="mt-1 truncate font-display text-4xl font-semibold tracking-tight lg:text-5xl">{data?.title ?? collection.title}</h1>
          {data && (
            <p className="mt-2 text-sm text-muted">
              {data.artistRefs.length > 0 ? <ArtistLinks track={{ artist: null, artistRefs: data.artistRefs }} /> : data.owner}
              {(data.artistRefs.length > 0 || data.owner) && ", "}
              {data.trackCount ?? data.tracks.length} {data.label === "Podcast" ? "episodes" : "songs"}
            </p>
          )}
          {data?.description && <p className="mt-2 line-clamp-2 max-w-2xl text-sm text-muted">{data.description}</p>}
          <div className={`mt-5 ${buttonRow} items-center gap-3`}>
            <button
              type="button"
              disabled={!data || data.tracks.length === 0}
              onClick={() => data && (queue.playAll(data.tracks), played(data))}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink disabled:opacity-40"
            >
              <PlayIcon size={16} /> Play
            </button>
            <button
              type="button"
              disabled={!data || data.tracks.length === 0}
              onClick={() => data && (queue.playAll(data.tracks, { shuffle: true }), played(data))}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
            >
              <ShuffleIcon size={16} /> Shuffle
            </button>
            <button
              type="button"
              disabled={!data || saving || data.tracks.length === 0}
              onClick={() => data && void save(data)}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
            >
              <PlusIcon size={16} /> Save to my playlists
            </button>
            {platform.isAndroid && isPodcastId(collection.id) && data && <SaveShowButton id={collection.id} data={data} />}
          </div>
        </div>
      </header>

      {!data && <TrackListSkeleton />}
      {data && data.tracks.length === 0 && <p className="text-sm text-muted">No playable songs.</p>}
      {data && data.tracks.length > 0 && (
        <>
          <TrackList
            label={data.title}
            tracks={data.tracks}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => (queue.playAll(data.tracks, { start: i }), played(data))}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={false}
            badge={platform.isAndroid ? (t) => episodeLabel(t) : undefined}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
            ]}
          />
          {data.truncated && (
            <p className="mt-4 text-sm text-muted">
              Showing the first {data.tracks.length} songs. Save it to your playlists to get all {data.trackCount}.
            </p>
          )}
        </>
      )}
    </div>
  );
}
