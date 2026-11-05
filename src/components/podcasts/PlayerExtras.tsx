import { useState } from "react";
import { soundFx, useSoundFx } from "../../audio/soundFx";
import { formatDuration } from "../../lib/format";
import { useBackToClose } from "../../platform/backHistory";
import { chapterAt, useChapters } from "../../podcasts/chapters";
import { isEpisode } from "../../podcasts/episodes";
import { EPISODE_SPEEDS, showSpeeds } from "../../podcasts/showSpeed";
import type { SourceTrack } from "../../sources/types";

/**
 * The full player's extras for long listening (Android): the chapter playing (tap for all of
 * them), and the speed of an episode's show.
 */

/** The chapter playing, under the title; opens the list of chapters. */
export function ChapterLine({ track, positionSec, onSeek }: { track: SourceTrack; positionSec: number; onSeek: (sec: number) => void }) {
  const list = useChapters(track);
  const [open, setOpen] = useState(false);
  useBackToClose(open, () => setOpen(false));
  if (list.length < 2) return null;
  const at = chapterAt(list, positionSec);
  const current = list[Math.max(0, at)];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-1 flex w-full min-w-0 items-center gap-2 text-left text-sm text-muted"
        aria-label={`Chapter ${Math.max(1, at + 1)} of ${list.length}: ${current.title}. Show chapters`}
      >
        <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-xs font-medium tabular-nums text-text">
          {Math.max(1, at + 1)}/{list.length}
        </span>
        <span className="truncate">{current.title}</span>
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/50" onClick={() => setOpen(false)}>
          <div role="dialog" aria-label="Chapters" className="max-h-[75%] overflow-y-auto rounded-t-2xl bg-panel pb-4" onClick={(e) => e.stopPropagation()}>
            <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
            <h2 className="px-5 pb-2 pt-3 font-display text-lg font-medium">Chapters</h2>
            <ol>
              {list.map((c, i) => (
                <li key={`${c.startSec}-${i}`}>
                  <button
                    type="button"
                    aria-current={i === at ? "true" : undefined}
                    onClick={() => {
                      onSeek(c.startSec);
                      setOpen(false);
                    }}
                    className={`flex w-full items-baseline gap-3 px-5 py-3 text-left ${i === at ? "bg-raised font-semibold text-text" : "text-text"}`}
                  >
                    <span className="w-14 shrink-0 text-xs tabular-nums text-muted">{formatDuration(c.startSec)}</span>
                    <span className="min-w-0 flex-1">{c.title}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </>
  );
}

/** An episode's speed (its show's, kept for its next episodes): tap for the next speed. */
export function SpeedButton({ track, durationSec }: { track: SourceTrack; durationSec: number }) {
  useSoundFx();
  if (!isEpisode(track, durationSec)) return null;
  const speed = soundFx.speedNow();
  const next = EPISODE_SPEEDS[(EPISODE_SPEEDS.indexOf(speed) + 1) % EPISODE_SPEEDS.length] ?? 1;
  return (
    <button
      type="button"
      aria-label={`Speed ${speed}×, for this show. Change to ${next}×`}
      onClick={() => showSpeeds.set(track, next)}
      className={`-mt-1 inline-flex h-9 min-w-12 shrink-0 items-center justify-center rounded-full px-2.5 text-sm font-semibold tabular-nums
        ${speed !== 1 ? "bg-brass text-brass-ink" : "bg-raised text-text"}`}
    >
      {Number(speed.toFixed(2))}×
    </button>
  );
}
