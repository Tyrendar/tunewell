import { useEffect, useState, type FormEvent } from "react";
import { ImportDestination } from "../components/import/ImportDestination";
import { PlaylistCover } from "../components/playlists/PlaylistCover";
import { ChevronLeftIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { formatDurationMs } from "../lib/format";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { platform } from "../platform";
import { playlistsStore } from "../playlists/usePlaylists";
import { repeatCount, songsToImport, useYouTubeImportState, youtubeImportSession } from "../import/youtubeImportSession";

const PRIMARY = "rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink disabled:opacity-50";
const SECONDARY = "rounded-full bg-raised px-4 py-2 text-sm hover:bg-line";
const SKIPPED_SHOWN = 20;
const PREVIEW_SHOWN = 100;

/** Playlists > Add YouTube playlist: read a public playlist and keep it as a local one. */
export function ImportYouTubeView({ onNavigate }: ViewProps) {
  const s = useYouTubeImportState();
  const [link, setLink] = useState("");

  // Finished: open the new playlist (the session is reset for next time).
  useEffect(() => {
    if (s.phase !== "done" || !s.result) return;
    const { id, name } = s.result;
    const count = songsToImport(s).length;
    youtubeImportSession.cancel();
    void playlistsStore.loadList();
    toast.show(`Imported ${count} ${count === 1 ? "song" : "songs"} into ${name}`);
    onNavigate("playlists", id);
  }, [s, onNavigate]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void youtubeImportSession.start(link);
  };

  return (
    <>
      <button type="button" onClick={() => onNavigate("playlists")} className="mb-6 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ChevronLeftIcon size={16} /> Playlists
      </button>
      <PageHeader title="Add a YouTube playlist" />

      {s.phase === "idle" && (
        <form onSubmit={submit} className="max-w-xl space-y-4">
          <p className="text-sm text-muted">
            Paste the link of a public YouTube or YouTube Music playlist. Its songs become a normal Tunewell playlist that
            keeps working even if the YouTube playlist changes or disappears.
          </p>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">YouTube playlist link</span>
            <input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://www.youtube.com/playlist?list=…"
              className="w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm focus:border-brass focus:outline-none"
            />
          </label>
          <button type="submit" className={PRIMARY} disabled={!link.trim()}>
            Read playlist
          </button>
          {s.error && (
            <p role="alert" className="rounded-lg border border-line px-4 py-3 text-sm text-danger">
              {s.error}
            </p>
          )}
        </form>
      )}

      {s.phase === "reading" && (
        <div className="max-w-xl space-y-4" aria-live="polite">
          <p className="text-sm">
            Reading {s.read?.title ? <span className="font-medium">{s.read.title}</span> : "the playlist"}
            {s.read && s.read.fetched > 0 && `: ${s.read.fetched}${s.read.total ? ` of ${s.read.total}` : ""} videos`}
          </p>
          <div
            className="h-2 overflow-hidden rounded-full bg-raised"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={s.read?.total ?? undefined}
            aria-valuenow={s.read?.total ? s.read.fetched : undefined}
          >
            {s.read?.total ? (
              <div className="h-full rounded-full bg-brass transition-[width]" style={{ width: `${(100 * s.read.fetched) / s.read.total}%` }} />
            ) : (
              <div className="h-full w-1/3 animate-pulse rounded-full bg-brass" />
            )}
          </div>
          <p className="text-xs text-muted">Big playlists take a little while; you can keep using Tunewell meanwhile.</p>
          <button type="button" className={SECONDARY} onClick={() => youtubeImportSession.cancel()}>
            Cancel
          </button>
        </div>
      )}

      {(s.phase === "review" || s.phase === "saving") && s.read && <Review />}
    </>
  );
}

function Review() {
  const s = useYouTubeImportState();
  const [showSongs, setShowSongs] = useState(false);
  const read = s.read!;
  const songs = songsToImport(s);
  const repeats = repeatCount(read);

  return (
    <div className="max-w-3xl space-y-8 pb-24">
      <div className="flex flex-wrap items-start gap-6">
        <PlaylistCover name={read.title ?? "Playlist"} urls={[]} coverUrl={read.artworkUrl} className="w-32 rounded-xl shadow-xl shadow-black/30" />
        <div className="min-w-0 flex-1">
          <ImportDestination
            name={s.name}
            onName={youtubeImportSession.setName}
            previous={s.previous}
            mode={s.mode}
            onMode={youtubeImportSession.setMode}
            updateNote="its songs are replaced with the playlist's current ones"
          />
        </div>
      </div>

      <dl className="flex flex-wrap gap-3 text-sm" aria-label="Import summary">
        {(
          [
            ["Songs", songs.length],
            ["Unavailable", read.skipped.length],
            ["Repeated", repeats],
          ] as const
        ).map(([label, n]) => (
          <div key={label} className="rounded-xl border border-line px-4 py-2">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-xl font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>

      {repeats > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={s.keepRepeats} onChange={(e) => youtubeImportSession.setKeepRepeats(e.target.checked)} />
          Keep repeated songs ({repeats} {repeats === 1 ? "video appears" : "videos appear"} more than once)
        </label>
      )}
      {read.truncated && (
        <p className="text-sm text-muted">This playlist is very long: only its first {read.fetched.toLocaleString()} videos were read.</p>
      )}

      {read.skipped.length > 0 && (
        <section aria-label="Unavailable videos">
          <h2 className="mb-2 font-display text-lg font-medium">Unavailable videos</h2>
          <p className="mb-2 text-xs text-muted">These can't be played and are left out.</p>
          <ul className="space-y-1 text-sm">
            {read.skipped.slice(0, SKIPPED_SHOWN).map((k) => (
              <li key={k.position} className="flex gap-3">
                <span className="w-10 shrink-0 text-right tabular-nums text-muted">{k.position}</span>
                <span className="min-w-0 truncate">{k.title}</span>
                <span className="shrink-0 text-muted">{k.reason}</span>
              </li>
            ))}
          </ul>
          {read.skipped.length > SKIPPED_SHOWN && <p className="mt-1 text-xs text-muted">and {read.skipped.length - SKIPPED_SHOWN} more</p>}
        </section>
      )}

      <section aria-label="Songs">
        <button type="button" className="text-sm text-muted hover:text-text" onClick={() => setShowSongs((v) => !v)} aria-expanded={showSongs}>
          {showSongs ? "Hide" : "Show"} the {songs.length} {songs.length === 1 ? "song" : "songs"}
        </button>
        {showSongs && (
          <ol className="mt-3 space-y-1 text-sm">
            {songs.slice(0, PREVIEW_SHOWN).map((t, i) => (
              <li key={`${t.sourceId}-${i}`} className="flex gap-3">
                <span className="w-8 shrink-0 text-right tabular-nums text-muted">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">
                  {t.title} <span className="text-muted">{t.artist ? `by ${t.artist}` : ""}</span>
                </span>
                <span className="shrink-0 tabular-nums text-muted">{formatDurationMs(t.durationMs)}</span>
              </li>
            ))}
            {songs.length > PREVIEW_SHOWN && <li className="text-xs text-muted">and {songs.length - PREVIEW_SHOWN} more</li>}
          </ol>
        )}
      </section>

      {s.error && (
        <p role="alert" className="text-sm text-danger">
          Couldn't import: {s.error}
        </p>
      )}
      {/* Phones: kept just above the mini player and tabs (fixed, it went behind them). */}
      <div className={`flex justify-center gap-3 ${platform.isTouch ? "sticky bottom-0 py-3" : "fixed bottom-24 left-0 right-0"}`}>
        <button type="button" className={`${PRIMARY} shadow-xl shadow-black/40`} disabled={s.phase === "saving" || songs.length === 0} onClick={() => void youtubeImportSession.confirm()}>
          {s.phase === "saving" ? "Importing…" : `Import ${songs.length} ${songs.length === 1 ? "song" : "songs"}`}
        </button>
        <button type="button" className={`${SECONDARY} shadow-xl shadow-black/40`} disabled={s.phase === "saving"} onClick={() => youtubeImportSession.cancel()}>
          Cancel
        </button>
      </div>
    </div>
  );
}
