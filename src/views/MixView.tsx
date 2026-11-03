import { useEffect, useState } from "react";
import { MixCover } from "../components/mixes/MixCover";
import { TrackList } from "../components/tracks/TrackList";
import { buttonRow } from "../components/ui/buttonRow";
import { EmptyState } from "../components/ui/EmptyState";
import { ChevronLeftIcon, PlayIcon, PlusIcon, ShuffleIcon, SparkleIcon } from "../components/ui/icons";
import { coverOf, recentlyPlayed } from "../home/recentlyPlayed";
import { importApi } from "../import/importApi";
import { errorMessage } from "../lib/errors";
import { formatRelative } from "../lib/format";
import { toast } from "../lib/toasts";
import type { Mix } from "../mixes/build";
import { mixesStore, useMixes } from "../mixes/store";
import type { ViewProps } from "../navigation";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { playlistsStore } from "../playlists/usePlaylists";
import { queue } from "../queue/useQueue";
import type { SourceTrack } from "../sources/types";

/** A playlist made for you (Android): play it, or keep this week's (or today's) as a playlist of your own. */
export function MixView({ mix: ref, onNavigate }: ViewProps) {
  const { mixes, loaded } = useMixes();
  const player = usePlayerState();
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => void mixesStore.load(), []);
  const mix = mixes.find((m) => m.id === ref?.mixId) ?? null;

  const back = (
    <button type="button" onClick={() => onNavigate("home")} className="mb-6 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
      <ChevronLeftIcon size={16} /> Home
    </button>
  );
  if (!mix) {
    return (
      <>
        {back}
        {loaded && (
          <EmptyState icon={SparkleIcon} title="This mix isn't here anymore">
            Mixes are made again from what you play. See Home for today's.
          </EmptyState>
        )}
      </>
    );
  }

  const play = (tracks: SourceTrack[], options: Parameters<typeof queue.playAll>[1]) => {
    queue.playAll(tracks, options);
    void recentlyPlayed.played({ kind: "mix", id: mix.id, title: mix.title, artworkUrls: coverOf(mix.tracks) });
  };

  const save = async (m: Mix) => {
    setSaving(true);
    try {
      const name = `${m.title} (${new Date(m.generatedAt).toLocaleDateString()})`;
      const saved = await importApi.importPlaylist({
        name, originSource: "tunewell", originId: `${m.id}:${m.generatedAt}`,
        entries: m.tracks.map((track) => ({ track, originId: track.sourceId })), replacePlaylistId: null, coverUrl: null, description: m.description,
      });
      void playlistsStore.loadList();
      toast.show(`Saved ${name} to your playlists`);
      onNavigate("playlists", saved.id);
    } catch (e) {
      toast.show(`Couldn't save ${m.title}: ${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="pb-8">
      {back}
      <header className="mb-8 flex flex-wrap items-end gap-6">
        <MixCover mix={mix} className="w-40 rounded-xl shadow-2xl shadow-black/40" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-xs font-medium text-muted">Made for you</p>
          <h1 className="mt-1 truncate font-display text-4xl font-semibold tracking-tight lg:text-5xl">{mix.title}</h1>
          <p className="mt-2 text-sm text-muted">{mix.description}</p>
          <p className="mt-1 text-xs text-muted">
            {mix.tracks.length} songs · made {formatRelative(mix.generatedAt)}
          </p>
          <div className={`mt-5 ${buttonRow} items-center gap-3`}>
            <button type="button" disabled={mix.tracks.length === 0} onClick={() => play(mix.tracks, { shuffle: false })}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink disabled:opacity-40">
              <PlayIcon size={16} /> Play
            </button>
            <button type="button" disabled={mix.tracks.length === 0} onClick={() => play(mix.tracks, { shuffle: true })}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40">
              <ShuffleIcon size={16} /> Shuffle
            </button>
            <button type="button" disabled={saving || mix.tracks.length === 0} onClick={() => void save(mix)}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40">
              <PlusIcon size={16} /> Save to my playlists
            </button>
          </div>
        </div>
      </header>
      <TrackList
        label={mix.title}
        tracks={mix.tracks}
        selectedId={selected}
        onSelect={setSelected}
        onActivate={(_, i) => play(mix.tracks, { start: i })}
        currentId={player.track?.sourceId ?? null}
        playing={player.status === "playing"}
        onTogglePlay={() => void playerActions.togglePlay()}
        stale={false}
        menuActions={(t) => [
          { label: "Play now", onSelect: () => queue.playNow(t) },
          { label: "Play next", onSelect: () => queue.playNext(t) },
          { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
        ]}
      />
    </div>
  );
}
