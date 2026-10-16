import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { cacheApi, type CacheInfo } from "../../cache/cacheApi";
import { offline } from "../../cache/offline";
import { formatBytes } from "../../lib/format";
import { toast } from "../../lib/toasts";
import { ConfirmDialog } from "../ui/Dialog";
import { SelectBox } from "./controls";
import { errorMessage } from "../../lib/errors";
import { platform } from "../../platform";

const GB = 1024 ** 3;
const LIMITS = [0.5, 1, 2, 5, 10, 20].map((g) => g * GB);
const EXPIRY: [number, string][] = [
  [7, "1 week"],
  [14, "2 weeks"],
  [30, "1 month"],
  [90, "3 months"],
  [0, "Never"],
];

type Pending = { kind: "clear" } | { kind: "move"; location: string | null };

/** Settings > Storage: how much the audio cache uses, its limit and location, and clearing it. */
export function StorageSettings() {
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  const run = async (work: () => Promise<CacheInfo>, done?: string) => {
    setBusy(true);
    try {
      setInfo(await work());
      setError(null);
      if (done) toast.show(done);
      void offline.refresh(); // clearing or shrinking the cache removes downloaded songs
    } catch (e) {
      const message = errorMessage(e);
      if (info) toast.show(message, "error");
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void run(cacheApi.info);
  }, []);

  const chooseFolder = async () => {
    const picked = await open({ directory: true, multiple: false, title: "Choose where to keep downloaded music" });
    if (typeof picked === "string") setPending({ kind: "move", location: picked });
  };

  if (error && !info) {
    return <p className="text-sm text-danger">Couldn't read the cache: {error}</p>;
  }
  if (!info) return <p className="text-sm text-muted">Checking the cache…</p>;

  const share = info.maxBytes > 0 ? Math.min(1, info.usedBytes / info.maxBytes) : 0;
  const limitOptions = LIMITS.includes(info.maxBytes) ? LIMITS : [...LIMITS, info.maxBytes].sort((a, b) => a - b);

  return (
    <div className="divide-y divide-line rounded-xl border border-line">
      <div className="px-4 py-4">
        <div className="flex items-baseline justify-between text-sm">
          <span>Downloaded music</span>
          <span className="tabular-nums text-muted">
            {formatBytes(info.usedBytes)} of {formatBytes(info.maxBytes)}
          </span>
        </div>
        <div
          className="mt-3 h-2 overflow-hidden rounded-full bg-raised"
          role="meter"
          aria-label="Cache usage"
          aria-valuemin={0}
          aria-valuemax={info.maxBytes}
          aria-valuenow={info.usedBytes}
        >
          <div className="h-full rounded-full bg-brass transition-[width]" style={{ width: `${share * 100}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted">
          {info.fileCount} {info.fileCount === 1 ? "song" : "songs"} ready to play offline
          {info.partialBytes > 0 && `, ${formatBytes(info.partialBytes)} downloading`}. Songs are saved as you play them;
          when the cache is full, the songs you played longest ago are removed first.
        </p>
      </div>

      <div className="px-4 py-3 text-sm">
        <label className="flex items-center justify-between gap-4">
          <span>Remove songs not played for</span>
          <SelectBox
            value={info.expireDays}
            disabled={busy}
            onChange={(days) => void run(() => cacheApi.setExpireDays(days))}
            options={EXPIRY}
          />
        </label>
        <p className="mt-2 text-xs text-muted">
          Your favorites, and songs in playlists you've played or edited in the last {Math.round(info.playlistInUseDays / 30)} months, stay
          cached, and are removed for space only if nothing else is left.
          {info.protectedCount > 0 &&
            ` Right now that's ${info.protectedCount} ${info.protectedCount === 1 ? "song" : "songs"} (${formatBytes(info.protectedBytes)}).`}
        </p>
      </div>

      <label className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
        <span>Maximum size</span>
        <SelectBox
          value={info.maxBytes}
          disabled={busy}
          onChange={(bytes) => void run(() => cacheApi.setMaxBytes(bytes))}
          options={limitOptions.map((b) => [b, formatBytes(b)])}
        />
      </label>

      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
        <div className="min-w-0">
          <p>Location</p>
          <p className="truncate text-xs text-muted" title={info.dir}>
            {info.dir}
          </p>
        </div>
        {platform.canChooseCacheLocation && <div className="flex shrink-0 gap-2">
          {!info.isDefault && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setPending({ kind: "move", location: null })}
              className="rounded-full px-3 py-1.5 text-muted hover:text-text"
            >
              Use default
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void chooseFolder()}
            className="rounded-full bg-raised px-4 py-1.5 hover:bg-line"
          >
            Change…
          </button>
        </div>}
      </div>

      <div className="flex items-center justify-between px-4 py-3 text-sm">
        <span>Clear the cache</span>
        <button
          type="button"
          disabled={busy || info.usedBytes === 0}
          onClick={() => setPending({ kind: "clear" })}
          className="rounded-full bg-raised px-4 py-1.5 hover:bg-line disabled:opacity-40"
        >
          Clear
        </button>
      </div>

      {pending?.kind === "clear" && (
        <ConfirmDialog
          title="Clear the cache?"
          message={`${formatBytes(info.usedBytes)} of downloaded music will be deleted. Songs download again when you play them.`}
          confirmLabel="Clear"
          onClose={() => setPending(null)}
          onConfirm={() => void run(cacheApi.clear, "Cache cleared")}
        />
      )}
      {pending?.kind === "move" && (
        <ConfirmDialog
          title="Change the cache location?"
          message={
            <>
              New downloads will go to{" "}
              <strong className="break-all text-text">
                {pending.location ? `${pending.location}${pending.location.includes("\\") ? "\\" : "/"}Tunewell cache` : "the default location"}
              </strong>
              . The current cache ({formatBytes(info.usedBytes)}) will be cleared.
            </>
          }
          confirmLabel="Change"
          onClose={() => setPending(null)}
          onConfirm={() => void run(() => cacheApi.setLocation(pending.location), "Cache location changed")}
        />
      )}
    </div>
  );
}
