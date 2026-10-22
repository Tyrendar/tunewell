import { useEffect, useState } from "react";
import { isKept, offline, offlineKey, useOffline, type CacheRemoval, type OfflineCollection } from "../../cache/offline";
import { errorMessage } from "../../lib/errors";
import { formatBytes } from "../../lib/format";
import { toast } from "../../lib/toasts";
import { platform } from "../../platform";
import type { SourceTrack } from "../../sources";
import { ConfirmDialog } from "../ui/Dialog";
import { DownloadedIcon, DownloadIcon } from "../ui/icons";

/** What a removal did, in a sentence (for a toast). */
export function describeRemoval(r: CacheRemoval): string {
  const parts: string[] = [];
  if (r.removed > 0) parts.push(`Removed ${r.removed} ${r.removed === 1 ? "song" : "songs"} (${formatBytes(r.freedBytes)})`);
  const keep = (by: string[]) => `${by.join(", ")} ${by.length === 1 ? "keeps" : "keep"}`;
  if (r.kept.length === 1) {
    parts.push(`"${r.kept[0].title}" stays: ${keep(r.kept[0].by)} it downloaded`);
  } else if (r.kept.length > 1) {
    parts.push(`${r.kept.length} songs stay: ${keep([...new Set(r.kept.flatMap((k) => k.by))])} them downloaded`);
  }
  return parts.length ? `${parts.join(". ")}.` : "Nothing was downloaded.";
}

/** Asks, then removes a playlist's (or Favorites') downloads and stops keeping it downloaded. */
export function RemoveDownloadDialog({ collection, name, onClose }: { collection: OfflineCollection; name: string; onClose: () => void }) {
  const what = platform.hasOfflineDownloads ? "download" : "cached songs";
  return (
    <ConfirmDialog
      title={platform.hasOfflineDownloads ? "Remove download?" : "Remove from cache?"}
      message={`The ${what} of "${name}" will be deleted to free space${platform.hasOfflineDownloads ? ", and songs added later won't be downloaded" : ""}. Songs another downloaded playlist keeps stay. The playlist itself stays.`}
      confirmLabel="Remove"
      onClose={onClose}
      onConfirm={() =>
        void offline.removeCollection(collection).then(
          (r) => toast.show(describeRemoval(r)),
          (e) => toast.show(`Couldn't remove: ${errorMessage(e)}`, "error"),
        )
      }
    />
  );
}

/**
 * Android: keep the playlist (or Favorites) downloaded for offline listening: its songs now,
 * and every song added to it later. Shows how many are downloaded. While songs are still
 * coming, tapping stops (what's downloaded stays); once complete, tapping offers to remove
 * the download.
 */
export function DownloadButton({ collection, name, tracks, onStart }: { collection: OfflineCollection; name: string; tracks: SourceTrack[]; onStart?: () => void }) {
  const state = useOffline();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const kept = isKept(state.kept, collection);
  const total = tracks.length;
  const done = tracks.filter((t) => state.downloaded.has(offlineKey(t))).length;
  const downloading = state.queue.pending > 0 && (kept || tracks.some((t) => state.requested.has(offlineKey(t))));

  useEffect(() => {
    void offline.refresh();
    void offline.loadKept();
  }, []);

  // Kept but incomplete (added while offline, or a download failed): fetch what's missing.
  const missing = kept && done < total && state.queue.pending === 0;
  useEffect(() => {
    if (missing) void offline.sync().catch(() => {});
  }, [missing]);

  const stop = async () => {
    try {
      await offline.stop(collection);
      toast.show(`Stopped. ${done} of ${total} ${total === 1 ? "song stays" : "songs stay"} downloaded.`);
    } catch (e) {
      toast.show(`Couldn't stop the download: ${errorMessage(e)}`, "error");
    }
  };

  const start = async () => {
    setBusy(true);
    try {
      onStart?.();
      await offline.keep(collection, tracks);
      toast.show(done < total ? `Downloading ${total - done} ${total - done === 1 ? "song" : "songs"} in the background` : "Kept downloaded");
    } catch (e) {
      toast.show(`Couldn't start the download: ${errorMessage(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const base = "inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-60";
  return (
    <>
      {!kept ? (
        <button type="button" disabled={busy} onClick={() => void start()} className={base}>
          <DownloadIcon size={16} /> Download{done > 0 && done < total ? ` · ${done} of ${total}` : ""}
        </button>
      ) : done < total ? (
        <button type="button" onClick={() => void stop()} aria-label={`Stop downloading (${done} of ${total} downloaded)`} className={base}>
          {downloading ? <span className="spinner text-brass" aria-hidden="true" /> : <DownloadIcon size={16} />} Stop · {done} of {total}
        </button>
      ) : (
        <button type="button" aria-pressed="true" aria-label="Downloaded (tap to remove the download)" onClick={() => setConfirm(true)} className={base}>
          <DownloadedIcon size={16} className="text-brass" /> Downloaded
        </button>
      )}
      {confirm && <RemoveDownloadDialog collection={collection} name={name} onClose={() => setConfirm(false)} />}
    </>
  );
}
