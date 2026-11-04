import { useEffect, useRef, useState } from "react";
import { artistApi } from "../artists/artistStore";
import { useFollowing, followStore } from "../artists/followStore";
import { browseApi } from "../browse/browseApi";
import { TrackList } from "../components/tracks/TrackList";
import { TrackArtwork } from "../components/ui/Artwork";
import { buttonRow } from "../components/ui/buttonRow";
import { CloseIcon, PlayIcon, PlusIcon, RetryIcon, SearchIcon, ShuffleIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { Switch } from "../components/settings/controls";
import { importApi } from "../import/importApi";
import { errorMessage } from "../lib/errors";
import { toast } from "../lib/toasts";
import { artistMix, BALANCE_LABELS, LENGTHS, mixName, type MixBalance, type PickedArtist } from "../mixes/artistMix";
import { gatherArtist } from "../mixes/gatherArtist";
import type { ViewProps } from "../navigation";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { playlistsStore } from "../playlists/usePlaylists";
import { artistKey, artistsOf, trackKey, type TasteProfile } from "../recommendations/profile";
import { recommendationsStore } from "../recommendations/store";
import { queue } from "../queue/useQueue";
import { musicSource, type ArtistSummary, type SourceTrack } from "../sources";

/** Artists picked at most. */
export const MAX_PICKED = 5;
const SEARCH_DELAY_MS = 400;
/** Your artists suggested to pick from. */
const SUGGESTED = 12;

/** Songs you don't want in it: left out of your taste, skipped more than played, or by artists you skip. */
function unwantedBy(profile: TasteProfile | null, picked: ReadonlySet<string>) {
  if (!profile) return () => false;
  return (t: SourceTrack) => {
    const key = trackKey(t);
    if (profile.dislikedTracks.has(key) || profile.excludedTracks.has(key)) return true;
    return artistsOf(t.artist).some((a) => !picked.has(artistKey(a)) && (profile.dislikedArtists.has(artistKey(a)) || profile.excludedArtists.has(artistKey(a))));
  };
}

/**
 * Make a playlist (Android): pick artists, and get a playlist of their songs and songs by
 * artists like them, as long and as adventurous as you choose. Play it, or save it.
 */
export function MakerView({ artist, onNavigate }: ViewProps) {
  const following = useFollowing();
  const player = usePlayerState();
  const [picked, setPicked] = useState<ArtistSummary[]>([]);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<ArtistSummary[] | null>(null);
  const [yours, setYours] = useState<ArtistSummary[]>([]);
  const [length, setLength] = useState<(typeof LENGTHS)[number]>(50);
  const [balance, setBalance] = useState<MixBalance>("balanced");
  /** Nothing but the picked artists' songs. */
  const [onlyThem, setOnlyThem] = useState(false);
  const [making, setMaking] = useState(false);
  const [result, setResult] = useState<{ name: string; tracks: SourceTrack[]; asked: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** What was found for each artist, kept for "Make again". */
  const gathered = useRef(new Map<string, Promise<PickedArtist>>());
  const profile = useRef<TasteProfile | null>(null);

  // Opened from an artist's page: that artist is picked.
  useEffect(() => {
    const id = artist?.id;
    if (!id) return;
    setPicked([{ id, name: artist.name, artworkUrl: null }]);
    // Their picture, from their page (usually kept from just now).
    void artistApi.get(id).then(
      (page) => setPicked((ps) => ps.map((p) => (p.id === id ? { ...p, artworkUrl: page.artworkUrl } : p))),
      () => {},
    );
  }, [artist?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- another artist's page

  // Your artists to pick from: the ones you follow, then the ones you play most.
  useEffect(() => {
    let current = true;
    void followStore.load();
    void recommendationsStore.profile().then(
      async (p) => {
        profile.current = p;
        const names = p.artists.slice(0, SUGGESTED).map((a) => a.name);
        const found = await browseApi.artists(names).catch(() => []);
        if (current) setYours(found);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setFound(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      (musicSource.searchAll ? musicSource.searchAll(q).then((r) => r.artists) : Promise.resolve([])).then(
        (artists) => current && setFound(artists),
        () => current && setFound([]),
      );
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  const pickedIds = new Set(picked.map((a) => a.id));
  const toggle = (a: ArtistSummary) => {
    if (pickedIds.has(a.id)) setPicked(picked.filter((p) => p.id !== a.id));
    else if (picked.length >= MAX_PICKED) toast.show(`Pick up to ${MAX_PICKED} artists`);
    else {
      setPicked([...picked, a]);
      setQuery("");
    }
  };

  const make = async () => {
    setMaking(true);
    try {
      const lists = await Promise.all(
        picked.map((a) => {
          const key = `${a.id}:${onlyThem}`;
          let p = gathered.current.get(key);
          if (!p) gathered.current.set(key, (p = gatherArtist({ name: a.name, id: a.id }, undefined, onlyThem)));
          return p.catch((e) => {
            gathered.current.delete(key); // tried again next time
            throw e;
          });
        }),
      );
      const keys = new Set(picked.map((a) => artistKey(a.name)));
      const tracks = artistMix(lists, length, balance, unwantedBy(profile.current, keys), Date.now() % 100_000, onlyThem);
      if (tracks.length === 0) throw new Error("no songs found for these artists");
      setResult({ name: mixName(lists.map((l) => l.name)), tracks, asked: length });
      setSelected(null);
    } catch (e) {
      toast.show(`Couldn't make the playlist: ${errorMessage(e)}`);
    } finally {
      setMaking(false);
    }
  };

  const save = async () => {
    if (!result) return;
    setSaving(true);
    try {
      const name = result.name.trim() || "My mix";
      const saved = await importApi.importPlaylist({
        name, originSource: "tunewell", originId: `maker:${Date.now()}`,
        entries: result.tracks.map((track) => ({ track, originId: track.sourceId })), replacePlaylistId: null, coverUrl: null,
        description: `Made from ${picked.map((a) => a.name).join(", ")}`,
      });
      void playlistsStore.loadList();
      toast.show(`Saved ${name} to your playlists`);
      onNavigate("playlists", saved.id);
    } catch (e) {
      toast.show(`Couldn't save the playlist: ${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  // Your artists: followed ones (with pictures) first, then the ones you play most.
  const suggestions = [...following.artists.map((a) => ({ id: a.id, name: a.name, artworkUrl: a.artworkUrl })), ...yours]
    .filter((a, i, all) => all.findIndex((x) => x.id === a.id || artistKey(x.name) === artistKey(a.name)) === i)
    .slice(0, SUGGESTED);
  const choices = found ?? suggestions;

  return (
    <div className="space-y-8 pb-8">
      <PageHeader title="Make a playlist" />
      <p className="-mt-4 text-sm text-muted">Pick up to {MAX_PICKED} artists. Tunewell makes a playlist of their songs{onlyThem ? "." : " and songs by artists like them."}</p>

      <section aria-labelledby="maker-artists" className="space-y-4">
        <h2 id="maker-artists" className="font-display text-xl font-medium">Artists</h2>
        {picked.length > 0 && (
          <ul aria-label="Picked artists" className="flex flex-wrap gap-2">
            {picked.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => toggle(a)} aria-label={`Remove ${a.name}`}
                  className="inline-flex items-center gap-2 rounded-full bg-brass py-1 pl-1 pr-3 text-sm font-semibold text-brass-ink">
                  <TrackArtwork track={{ sourceId: a.id, artworkUrl: a.artworkUrl }} size="small" className="h-7 w-7 rounded-full" />
                  {a.name}
                  <CloseIcon size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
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
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-muted">{found ? "Artists found" : "Your artists"}</h3>
          {choices.length === 0 ? (
            <p className="text-sm text-muted">{found ? `No artists found for "${query.trim()}".` : "Find an artist above."}</p>
          ) : (
            <ul aria-label={found ? "Artists found" : "Your artists"} className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
              {choices.map((a) => {
                const on = pickedIds.has(a.id);
                return (
                  <li key={a.id} className="w-20 shrink-0">
                    <button type="button" aria-pressed={on} aria-label={`Pick ${a.name}`} onClick={() => toggle(a)} className="w-full text-center">
                      <TrackArtwork track={{ sourceId: a.id, artworkUrl: a.artworkUrl }} size="large" className={`w-full rounded-full ${on ? "ring-4 ring-brass" : ""}`} />
                      <span className="mt-1.5 block truncate text-xs font-medium">{a.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section aria-label="Options" className="space-y-4">
        <Choice label="Length" value={length} options={LENGTHS.map((n) => [n, `${n} songs`] as const)} onChange={setLength} />
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Only these artists</p>
            <p className="text-xs text-muted">No songs by other artists.</p>
          </div>
          <Switch label="Only these artists" checked={onlyThem} onChange={setOnlyThem} />
        </div>
        {!onlyThem && (
          <Choice label="Mix" value={balance} options={(Object.keys(BALANCE_LABELS) as MixBalance[]).map((b) => [b, BALANCE_LABELS[b]] as const)} onChange={setBalance} />
        )}
        <button
          type="button"
          disabled={picked.length === 0 || making}
          onClick={() => void make()}
          className="rounded-full bg-brass px-6 py-3 text-sm font-semibold text-brass-ink disabled:opacity-40"
        >
          {making ? "Making your playlist…" : result ? "Make a new one" : "Make playlist"}
        </button>
      </section>

      {result && (
        <section aria-label="Your playlist" className="space-y-4">
          <label className="block">
            <span className="text-xs font-medium text-muted">Name</span>
            <input
              value={result.name}
              onChange={(e) => setResult({ ...result, name: e.target.value })}
              className="mt-1 block w-full max-w-xl rounded-lg border border-line bg-raised px-3 py-2 font-display text-xl font-semibold focus:border-brass focus:outline-none"
            />
          </label>
          <p className="text-sm text-muted">
            {result.tracks.length} songs
            {result.tracks.length < result.asked && ` (all that were found by ${picked.length === 1 ? "this artist" : "these artists"})`}
          </p>
          <div className={`${buttonRow} items-center gap-3`}>
            <button type="button" onClick={() => queue.playAll(result.tracks, { shuffle: false })}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink">
              <PlayIcon size={16} /> Play
            </button>
            <button type="button" onClick={() => queue.playAll(result.tracks, { shuffle: true })}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line">
              <ShuffleIcon size={16} /> Shuffle
            </button>
            <button type="button" disabled={making} onClick={() => void make()}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40">
              <RetryIcon size={16} /> Make again
            </button>
            <button type="button" disabled={saving} onClick={() => void save()}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40">
              <PlusIcon size={16} /> Save to my playlists
            </button>
          </div>
          <TrackList
            label={result.name}
            tracks={result.tracks}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => queue.playAll(result.tracks, { start: i })}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={making}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
              { label: "Remove from this playlist", onSelect: () => setResult({ ...result, tracks: result.tracks.filter((x) => trackKey(x) !== trackKey(t)) }) },
            ]}
          />
        </section>
      )}
    </div>
  );
}

/** A row of options, one chosen (a radio group of buttons). */
function Choice<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex flex-wrap gap-2">
        {options.map(([v, text]) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${value === v ? "bg-text text-ink" : "bg-raised text-muted hover:bg-line hover:text-text"}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
