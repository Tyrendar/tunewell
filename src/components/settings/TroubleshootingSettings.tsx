import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { toast } from "../../lib/toasts";
import { SettingRow } from "./controls";

/** Settings > Troubleshooting: where the log files are, and (Android) the downloader's updates. */
export function TroubleshootingSettings() {
  const [dir, setDir] = useState<string | null>(null);

  useEffect(() => {
    void invoke<string>("log_dir").then(setDir).catch(() => setDir(null));
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(dir ?? "");
      toast.show("Folder path copied");
    } catch {
      toast.show("Couldn't copy the path", "error");
    }
  };

  return (
    <div className="divide-y divide-line rounded-xl border border-line">
      <DownloaderUpdates />
      <SettingRow
        label="Log files"
        detail="Tunewell records problems here (the last few MB). Useful when something goes wrong."
      >
        <button
          type="button"
          disabled={!dir}
          onClick={() => void copy()}
          className="shrink-0 rounded-full bg-raised px-4 py-1.5 text-sm hover:bg-line disabled:opacity-40"
        >
          Copy folder path
        </button>
      </SettingRow>
      {dir && <p className="truncate px-4 py-2 text-xs text-muted" title={dir}>{dir}</p>}
    </div>
  );
}

/** What services/tunewell_source/updates.py reports. */
export interface DownloaderStatus {
  supported: boolean;
  builtIn?: string | null;
  active?: string | null;
  updated?: boolean;
  /** The version the app's next start will use, when that's not the one in use. */
  pending?: string | null;
  checking?: boolean;
  lastResult?: { outcome: "current" | "updated" | "failed" | "reverted"; version?: string; message?: string } | null;
}

const updatesCall = (action: "status" | "check" | "revert") => invoke<DownloaderStatus>("source_updates", { action });

/**
 * yt-dlp downloads the songs; when YouTube changes, a newer yt-dlp fixes playback. Where the
 * app can update it itself (Android), this shows the version in use and checks for a newer one.
 */
function DownloaderUpdates() {
  const [status, setStatus] = useState<DownloaderStatus | null>(null);
  const run = (action: "status" | "check" | "revert") =>
    updatesCall(action)
      .then(setStatus)
      .catch(() => setStatus(null));

  useEffect(() => {
    void run("status");
  }, []);

  // The check runs in the background: follow it until it's done.
  const checking = status?.checking ?? false;
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(() => void run("status"), 1500);
    return () => clearInterval(timer);
  }, [checking]);

  if (!status?.supported) return null;
  const result = status.lastResult;
  const outcome =
    checking ? "Checking for a newer version…"
    : result?.outcome === "current" ? "It's up to date."
    : status.pending && status.pending !== status.builtIn ? `Version ${status.pending} is ready: it's used from the next start of the app (close it fully, then open it again).`
    : status.pending ? "Back to the built-in version from the next start of the app."
    : result?.outcome === "updated" ? `Updated to ${result.version}.`
    : result?.outcome === "failed" ? `Couldn't update: ${result.message ?? "unknown error"}`
    : result?.outcome === "reverted" ? "Back to the built-in version."
    : "Tunewell checks for a newer version once a day.";

  return (
    <SettingRow
      label="YouTube downloader"
      detail={`yt-dlp ${status.active ?? "?"}${status.updated ? ` (updated; built in: ${status.builtIn})` : " (built in)"}. ${outcome}`}
    >
      <div className="flex shrink-0 flex-wrap justify-end gap-2">
        {status.updated && !status.pending && (
          <button
            type="button"
            disabled={checking}
            onClick={() => void run("revert")}
            className="rounded-full px-3 py-1.5 text-sm text-muted hover:text-text disabled:opacity-40"
          >
            Use built-in version
          </button>
        )}
        <button
          type="button"
          disabled={checking}
          onClick={() => void run("check")}
          className="rounded-full bg-raised px-4 py-1.5 text-sm hover:bg-line disabled:opacity-40"
        >
          {checking ? "Checking…" : "Check for update"}
        </button>
      </div>
    </SettingRow>
  );
}
