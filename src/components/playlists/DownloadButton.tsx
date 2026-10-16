import { useEffect, useState } from "react";
import { offline, offlineKey, useOffline } from "../../cache/offline";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import type { SourceTrack } from "../../sources";
import { DownloadedIcon, DownloadIcon } from "../ui/icons";

/**
 * Android: download the whole playlist for offline listening. Shows how many of its songs are
 * downloaded; while they download, tapping stops the downloads.
 */
export function DownloadButton({ tracks, onStart }: { tracks: SourceTrack[]; onStart?: () => void }) {
  const state = useOffline();
  const [busy, setBusy] = useState(false);
  const total = tracks.length;
  const done = tracks.filter((t) => state.downloaded.has(offlineKey(t))).length;
  const downloading = state.queue.pending > 0 && tracks.some((t) => state.requested.has(offlineKey(t)));

  useEffect(() => {
    void offline.refresh();
  }, []);

  const start = async () => {
    setBusy(true);
    try {
      onStart?.();
      await offline.download(tracks);
      toast.show(`Downloading ${total - done} ${total - done === 1 ? "song" : "songs"} in the background`);
    } catch (e) {
      toast.show(`Couldn't start the download: ${errorMessage(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const base = "inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-60";
  if (done === total) {
    return (
      <button type="button" disabled className={base}>
        <DownloadedIcon size={16} className="text-brass" /> Downloaded
      </button>
    );
  }
  if (downloading) {
    return (
      <button type="button" onClick={() => void offline.cancel()} aria-label={`Stop downloading (${done} of ${total} downloaded)`} className={base}>
        <span className="spinner text-brass" aria-hidden="true" /> Stop · {done} of {total}
      </button>
    );
  }
  return (
    <button type="button" disabled={busy} onClick={() => void start()} className={base}>
      <DownloadIcon size={16} /> {done > 0 ? `Download · ${done} of ${total}` : "Download"}
    </button>
  );
}
