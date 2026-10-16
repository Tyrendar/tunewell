import { useEffect, useState } from "react";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { queue } from "../../queue/useQueue";
import { tauriRecSource } from "../../recommendations/store";
import type { SourceTrack } from "../../sources";
import { TrackArtwork } from "../ui/Artwork";
import { PlusIcon, RetryIcon } from "../ui/icons";

const SHOWN = 10;
const SEEDS = 5;

const keyOf = (t: SourceTrack) => `${t.source}:${t.sourceId}`;

type Loaded = { status: "loading" } | { status: "ready"; songs: SourceTrack[] } | { status: "error"; message: string };

/** Per list, for this session: coming back to a playlist doesn't look them up again. */
const remembered = new Map<string, SourceTrack[]>();

/**
 * Seeds for the lookup: the songs played most, plus a few others so different parts of the
 * playlist get a say. `round` > 0 (Refresh) picks other songs.
 */
export function pickSeeds<T extends SourceTrack & { playCount?: number }>(tracks: T[], round: number): T[] {
  const byPlays = [...tracks].sort((a, b) => (b.playCount ?? 0) - (a.playCount ?? 0));
  if (round === 0) {
    const top = byPlays.slice(0, 3);
    const rest = tracks.filter((t) => !top.includes(t));
    const step = Math.max(1, Math.floor(rest.length / (SEEDS - top.length)));
    return [...top, ...rest.filter((_, i) => i % step === 0)].slice(0, SEEDS);
  }
  // Later rounds: spread over the whole playlist, starting somewhere else each time.
  const offset = (round * 7) % Math.max(1, tracks.length);
  const rotated = [...tracks.slice(offset), ...tracks.slice(0, offset)];
  const step = Math.max(1, Math.floor(rotated.length / SEEDS));
  return rotated.filter((_, i) => i % step === 0).slice(0, SEEDS);
}

/** Similar songs for the seeds, taking turns between them, without the playlist's own songs. */
export function mergeSimilar(lists: SourceTrack[][], exclude: Set<string>, limit = SHOWN): SourceTrack[] {
  const seen = new Set(exclude);
  const merged: SourceTrack[] = [];
  for (let i = 0; merged.length < limit && lists.some((l) => i < l.length); i++) {
    for (const list of lists) {
      const song = list[i];
      if (song && !seen.has(keyOf(song)) && merged.length < limit) {
        seen.add(keyOf(song));
        merged.push(song);
      }
    }
  }
  return merged;
}

interface PlaylistRecommendationsProps {
  /** Identifies the list (e.g. "playlist:7", "favorites") for remembering results. */
  listKey: string;
  tracks: (SourceTrack & { playCount?: number })[];
  onAdd: (track: SourceTrack) => Promise<unknown>;
  /** Where songs are added, for messages ("Favorites", the playlist's name). */
  addTo: string;
}

/** "Recommended songs" under a playlist: similar songs, each added with one tap (like Spotify). */
export function PlaylistRecommendations({ listKey, tracks, onAdd, addTo }: PlaylistRecommendationsProps) {
  const [round, setRound] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>(() => {
    const songs = remembered.get(listKey);
    return songs ? { status: "ready", songs } : { status: "loading" };
  });
  const inList = new Set(tracks.map(keyOf));
  const hasTracks = tracks.length > 0;

  useEffect(() => {
    if (!hasTracks) return;
    if (round === 0 && remembered.has(listKey)) return;
    let cancelled = false;
    setLoaded({ status: "loading" });
    const seeds = pickSeeds(tracks, round);
    void Promise.allSettled(seeds.map((s) => tauriRecSource.similar(s))).then((results) => {
      if (cancelled) return;
      const lists = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      if (lists.length === 0) {
        const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
        setLoaded({ status: "error", message: failure ? errorMessage(failure.reason) : "No suggestions" });
        return;
      }
      const songs = mergeSimilar(lists, new Set(tracks.map(keyOf)));
      remembered.set(listKey, songs);
      setLoaded({ status: "ready", songs });
    });
    return () => {
      cancelled = true;
    };
    // Looked up once per list (and per Refresh), not on every change to the playlist.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, round, hasTracks]);

  if (!hasTracks) return null;

  const add = async (song: SourceTrack) => {
    try {
      await onAdd(song);
      toast.show(`Added to ${addTo}`);
    } catch (e) {
      toast.show(`Couldn't add it: ${errorMessage(e)}`, "error");
    }
  };

  // Songs added since the lookup are in the playlist now: don't offer them again.
  const songs = loaded.status === "ready" ? loaded.songs.filter((s) => !inList.has(keyOf(s))) : [];

  return (
    <section aria-label="Recommended songs" className="mt-12">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold">Recommended songs</h2>
        <button
          type="button"
          onClick={() => setRound((r) => r + 1)}
          disabled={loaded.status === "loading"}
          className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-muted hover:bg-raised hover:text-text disabled:opacity-40"
        >
          <RetryIcon size={15} /> Refresh
        </button>
      </div>
      <p className="mb-4 text-sm text-muted">Based on the songs in this playlist</p>

      {loaded.status === "loading" ? (
        <div aria-hidden="true" className="space-y-2">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 py-1.5">
              <div className="h-11 w-11 rounded bg-raised" />
              <div className="h-3 w-40 rounded bg-raised" />
            </div>
          ))}
        </div>
      ) : loaded.status === "error" ? (
        <p className="text-sm text-muted">
          Couldn't find suggestions: {loaded.message}{" "}
          <button type="button" onClick={() => setRound((r) => r + 1)} className="underline hover:text-text">
            Try again
          </button>
        </p>
      ) : songs.length === 0 ? (
        <p className="text-sm text-muted">No suggestions found right now. Try Refresh.</p>
      ) : (
        <ul className="space-y-1">
          {songs.map((song) => (
            <li key={keyOf(song)} className="flex items-center gap-3 rounded-md px-1 py-1.5 hover:bg-raised/50">
              <button
                type="button"
                onClick={() => queue.playNow(song)}
                aria-label={`Play ${song.title}`}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <TrackArtwork track={song} size="small" className="w-11 shrink-0 rounded" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{song.title}</span>
                  <span className="block truncate text-xs text-muted">{song.artist ?? "Unknown artist"}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => void add(song)}
                aria-label={`Add ${song.title} to ${addTo}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-sm hover:bg-raised"
              >
                <PlusIcon size={14} /> Add
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
