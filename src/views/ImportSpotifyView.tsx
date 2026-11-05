import { useEffect, useRef, useState, type FormEvent } from "react";
import { ImportDestination } from "../components/import/ImportDestination";
import { TrackArtwork } from "../components/ui/Artwork";
import { ChevronLeftIcon, DownloadIcon, PauseIcon, PlayIcon } from "../components/ui/icons";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import { PageHeader } from "../components/ui/PageHeader";
import { errorMessage } from "../lib/errors";
import { formatDurationMs } from "../lib/format";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { playlistsStore } from "../playlists/usePlaylists";
import { importSession, summarize, useImportState, type ImportRow } from "../import/importSession";
import { searchQuery } from "../import/matcher";
import { SPOTIFY_LINK_LIMIT } from "../import/importApi";
import { noteTone } from "../components/ui/noteTone";
import { platform } from "../platform";
import type { SourceTrack } from "../sources";

const PRIMARY = "rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink disabled:opacity-50";
const SECONDARY = "rounded-full bg-raised px-4 py-2 text-sm hover:bg-line";

/** Playlists > Import from Spotify: read an exported file, match its songs, review, import. */
export function ImportSpotifyView({ onNavigate }: ViewProps) {
  const s = useImportState();
  const file = useRef<HTMLInputElement>(null);

  // Finished: open the new playlist (the session is reset for next time).
  useEffect(() => {
    if (s.phase !== "done" || !s.result) return;
    const { id, name } = s.result;
    const count = summarize(s.rows).importing;
    importSession.cancel();
    void playlistsStore.loadList();
    toast.show(`Imported ${count} ${count === 1 ? "song" : "songs"} into ${name}`);
    onNavigate("playlists", id);
  }, [s.phase, s.result, s.rows, onNavigate]);

  const [readError, setReadError] = useState<string | null>(null);
  const pick = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = ""; // so choosing the same file again (after a problem) is noticed
    if (!f) return;
    setReadError(null);
    let text: string;
    try {
      text = await f.text();
    } catch (e) {
      setReadError(`Couldn't read "${f.name}": ${errorMessage(e)}`);
      return;
    }
    void importSession.start(text, f.name);
  };

  return (
    <>
      <button type="button" onClick={() => onNavigate("playlists")} className="mb-6 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ChevronLeftIcon size={16} /> Playlists
      </button>
      <PageHeader title="Import from Spotify" />

      {s.phase === "idle" && platform.isAndroid && <FromLink />}

      {s.phase === "reading" && (
        <div className="max-w-xl space-y-4" aria-live="polite">
          <p className="text-sm">Reading the playlist from Spotify…</p>
          <div aria-hidden="true" className="progress-indeterminate h-2 overflow-hidden rounded-full bg-raised" />
          <button type="button" className={SECONDARY} onClick={() => importSession.cancel()}>
            Cancel
          </button>
        </div>
      )}

      {s.phase === "idle" && (
        <div className="max-w-xl space-y-5">
          {platform.isAndroid && <h2 className="pt-4 font-display text-xl font-medium">Or from an exported file</h2>}
          <ol className="list-decimal space-y-2 rounded-xl border border-line p-5 pl-9 text-sm text-muted">
            <li>
              Export the playlist from Spotify as a CSV file, for example with <span className="text-text">Exportify</span>{" "}
              (exportify.app). Export tools can usually only read playlists you own or collaborate on; that's a Spotify rule.
            </li>
            <li>Choose the file here. Tunewell finds each song on YouTube Music, and asks you about any it isn't sure of.</li>
            <li>The result is a normal playlist: it doesn't depend on Spotify afterwards.</li>
          </ol>
          <input ref={file} type="file" accept=".csv,text/csv" className="hidden" aria-label="Spotify playlist export (CSV)" onChange={(e) => void pick(e.currentTarget)} />
          <button type="button" className={`${PRIMARY} inline-flex items-center gap-2`} onClick={() => file.current?.click()}>
            <DownloadIcon size={16} /> Choose CSV file…
          </button>
          {(readError ?? (s.linkFailed ? null : s.error)) && (
            <p role="alert" className="rounded-lg border border-line px-4 py-3 text-sm text-danger">
              {readError ?? s.error}
            </p>
          )}
        </div>
      )}

      {s.phase === "matching" && s.playlist && (
        <div className="max-w-xl space-y-4" aria-live="polite">
          <p className="text-sm">
            Finding the songs of <span className="font-medium">{s.playlist.name}</span> on YouTube Music: {s.done} of {s.rows.length}
          </p>
          <div className="h-2 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={s.rows.length} aria-valuenow={s.done}>
            <div className="h-full rounded-full bg-brass transition-[width]" style={{ width: `${(100 * s.done) / Math.max(1, s.rows.length)}%` }} />
          </div>
          <p className="text-xs text-muted">You can keep using Tunewell meanwhile; come back here to review.</p>
          <button type="button" className={SECONDARY} onClick={() => importSession.cancel()}>
            Cancel
          </button>
        </div>
      )}

      {(s.phase === "review" || s.phase === "saving") && s.playlist && <Review />}
    </>
  );
}

function Review() {
  const s = useImportState();
  const [showMatched, setShowMatched] = useState(false);
  const counts = summarize(s.rows);
  const indexed = s.rows.map((row, index) => ({ row, index }));
  const toCheck = indexed.filter(({ row }) => !row.decided && row.status === "uncertain");
  const missing = indexed.filter(({ row }) => !row.decided && (row.status === "notFound" || row.status === "failed"));
  const matched = indexed.filter(({ row }) => row.decided || row.status === "matched");

  return (
    <div className="max-w-3xl space-y-8 pb-24">
      <ImportDestination
        name={s.name}
        onName={importSession.setName}
        previous={s.previous}
        mode={s.mode}
        onMode={importSession.setMode}
        updateNote="songs you matched last time are kept"
      />

      <dl className="flex flex-wrap gap-3 text-sm" aria-label="Import summary">
        {(
          [
            ["Matched", counts.matched, "text-text"],
            ["Uncertain", counts.uncertain, "text-brass"],
            ["Not found", counts.notFound, "text-muted"],
          ] as const
        ).map(([label, n, color]) => (
          <div key={label} className="rounded-xl border border-line px-4 py-2">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className={`text-xl font-semibold tabular-nums ${color}`}>{n}</dd>
          </div>
        ))}
      </dl>
      {s.playlist!.truncated && (
        <p className={`text-sm ${noteTone}`}>
          Spotify's public page lists only the first {SPOTIFY_LINK_LIMIT} songs of a playlist. For all of them, export it as a CSV
          file (Exportify) and import that instead.
        </p>
      )}
      {s.playlist!.skipped.length > 0 && (
        <p className="text-xs text-muted">
          {s.playlist!.skipped.length} {s.playlist!.skipped.length === 1 ? "row" : "rows"} in the file weren't songs and were left out:{" "}
          {s.playlist!.skipped.map((k) => `${k.title} (${k.reason})`).join("; ")}.
        </p>
      )}

      {toCheck.length > 0 && (
        <section aria-label="Check these">
          <h2 className="mb-1 font-display text-lg font-medium">Check these</h2>
          <p className="mb-3 text-xs text-muted">The best guess is picked; choose another, search, or skip.</p>
          <div className="space-y-3">
            {toCheck.map(({ row, index }) => (
              <RowCard key={index} row={row} index={index} />
            ))}
          </div>
        </section>
      )}

      {missing.length > 0 && (
        <section aria-label="Not found">
          <h2 className="mb-1 font-display text-lg font-medium">Not found</h2>
          <p className="mb-3 text-xs text-muted">These will be left out unless you find them.</p>
          <div className="space-y-3">
            {missing.map(({ row, index }) => (
              <RowCard key={index} row={row} index={index} />
            ))}
          </div>
        </section>
      )}

      {matched.length > 0 && (
        <section aria-label="Matched">
          <button type="button" className="text-sm text-muted hover:text-text" onClick={() => setShowMatched((v) => !v)} aria-expanded={showMatched}>
            {showMatched ? "Hide" : "Show"} {matched.length} matched {matched.length === 1 ? "song" : "songs"}
          </button>
          {showMatched && (
            <ul className="mt-3 space-y-1">
              {matched.map(({ row, index }) => (
                <MatchedRow key={index} row={row} index={index} />
              ))}
            </ul>
          )}
        </section>
      )}

      {s.error && (
        <p role="alert" className="text-sm text-danger">
          Couldn't import: {s.error}
        </p>
      )}
      {/* Phones: kept just above the mini player and tabs (fixed, it went behind them). */}
      <div className={`flex justify-center gap-3 ${platform.isTouch ? "sticky bottom-0 py-3" : "fixed bottom-24 left-0 right-0"}`}>
        <button type="button" className={`${PRIMARY} shadow-xl shadow-black/40`} disabled={s.phase === "saving" || counts.importing === 0} onClick={() => void importSession.confirm()}>
          {s.phase === "saving" ? "Importing…" : `Import ${counts.importing} ${counts.importing === 1 ? "song" : "songs"}`}
        </button>
        <button type="button" className={`${SECONDARY} shadow-xl shadow-black/40`} disabled={s.phase === "saving"} onClick={() => importSession.cancel()}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Original({ row }: { row: ImportRow }) {
  const { song } = row;
  return (
    <div className="min-w-0">
      <p className="truncate text-sm font-medium">{song.title}</p>
      <p className="truncate text-xs text-muted">
        {[song.artists.join(", "), song.album, formatDurationMs(song.durationMs)].filter(Boolean).join(", ")}
      </p>
    </div>
  );
}

function CandidateLabel({ track }: { track: SourceTrack }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <TrackArtwork track={track} size="small" className="w-8 shrink-0 rounded" />
      <span className="min-w-0">
        <span className="block truncate text-sm">{track.title}</span>
        <span className="block truncate text-xs text-muted">
          {[track.artist, formatDurationMs(track.durationMs)].filter(Boolean).join(", ")}
        </span>
      </span>
    </span>
  );
}

/**
 * Listen before choosing: plays the match in the player (after the current song; the rest of
 * the queue follows), and pauses it again. The same button resumes it.
 */
function Listen({ track }: { track: SourceTrack }) {
  const s = usePlayerState();
  const mine = s.track?.source === track.source && s.track?.sourceId === track.sourceId;
  const playing = mine && s.status === "playing";
  const loading = mine && (s.status === "loading" || s.buffering);
  return (
    <button
      type="button"
      aria-label={playing ? `Pause ${track.title}` : `Listen to ${track.title}`}
      title={playing ? "Pause" : "Listen"}
      onClick={() => (mine ? void playerActions.togglePlay() : queue.playNow(track))}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors
        ${mine ? "bg-brass text-brass-ink" : "bg-raised text-text hover:bg-line"} ${loading ? "animate-pulse" : ""}`}
    >
      {playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
    </button>
  );
}

/** One song to decide: its candidates (each to listen to), Skip, and a search box. */
function RowCard({ row, index }: { row: ImportRow; index: number }) {
  const [query, setQuery] = useState(searchQuery(row.song));
  const [busy, setBusy] = useState(false);
  const search = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await importSession.searchAgain(index, query);
    setBusy(false);
  };
  const name = `choice-${index}`;
  return (
    <div className="rounded-xl border border-line p-4" role="group" aria-label={row.song.title}>
      <Original row={row} />
      {row.status === "failed" && <p className="mt-1 text-xs text-danger">Couldn't search: {row.error}</p>}
      {row.candidates.length > 0 && (
        <div className="mt-3 space-y-1">
          {row.candidates.map((c) => (
            <div key={c.track.sourceId} className="flex items-center gap-2 rounded-lg pr-2 hover:bg-raised">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-2 py-1.5">
                <input
                  type="radio"
                  name={name}
                  checked={row.chosen?.sourceId === c.track.sourceId}
                  onChange={() => importSession.choose(index, c.track)}
                />
                <CandidateLabel track={c.track} />
              </label>
              <Listen track={c.track} />
            </div>
          ))}
        </div>
      )}
      <label className="mt-1 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm text-muted hover:bg-raised">
        <input type="radio" name={name} checked={row.chosen === null} onChange={() => importSession.choose(index, null)} />
        Skip this song
      </label>
      <form onSubmit={search} className="mt-3 flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={`Search for ${row.song.title}`}
          placeholder="Search, or paste a YouTube link"
          className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-1.5 text-sm focus:border-brass focus:outline-none"
        />
        <button type="submit" className={SECONDARY} disabled={busy}>
          {busy ? "Searching…" : "Search"}
        </button>
      </form>
      {row.error && row.status !== "failed" && <p className="mt-1 text-xs text-danger">{row.error}</p>}
    </div>
  );
}

function MatchedRow({ row, index }: { row: ImportRow; index: number }) {
  const [changing, setChanging] = useState(false);
  if (changing) return <li><RowCard row={row} index={index} /></li>;
  return (
    <li className="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 hover:bg-raised">
      <Original row={row} />
      <div className="flex min-w-0 items-center gap-3">
        {row.chosen ? <CandidateLabel track={row.chosen} /> : <span className="text-xs text-muted">Skipped</span>}
        {row.chosen && <Listen track={row.chosen} />}
        {row.reused && <span className="shrink-0 text-xs text-muted">(from last import)</span>}
        <button type="button" className="shrink-0 text-xs text-muted underline hover:text-text" onClick={() => setChanging(true)}>
          Change
        </button>
      </div>
    </li>
  );
}

/** Android: import by pasting a playlist's (or album's) Spotify link; no account or export needed. */
function FromLink() {
  const s = useImportState();
  const [link, setLink] = useState(s.link ?? "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (link.trim()) void importSession.startFromLink(link.trim());
  };
  return (
    <form onSubmit={submit} className="max-w-xl space-y-3">
      <h2 className="font-display text-xl font-medium">From a link</h2>
      <p className="text-sm text-muted">
        Paste a public Spotify playlist or album link (Share › Copy link). Tunewell reads its songs from Spotify's public page, finds
        each on YouTube Music, and asks you about any it isn't sure of. Up to {SPOTIFY_LINK_LIMIT} songs.
      </p>
      <label className="block">
        <span className="sr-only">Spotify playlist link</span>
        <input
          type="url"
          inputMode="url"
          value={link}
          spellCheck={false}
          placeholder="https://open.spotify.com/playlist/…"
          onChange={(e) => setLink(e.target.value)}
          className="w-full rounded-full border border-line bg-raised px-4 py-3 text-sm placeholder:text-muted focus:border-brass focus:outline-none"
        />
      </label>
      <button type="submit" disabled={!link.trim()} className={PRIMARY}>
        Import
      </button>
      {s.error && s.linkFailed && (
        <p role="alert" className="rounded-lg border border-line px-4 py-3 text-sm text-danger">
          Couldn't read that playlist: {s.error}
        </p>
      )}
    </form>
  );
}
