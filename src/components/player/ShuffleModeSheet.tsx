import { useBackToClose } from "../../platform/backHistory";
import { AVAILABLE_MODES, SHUFFLE_MODES, type ShuffleMode } from "../../queue/shuffle/engine";
import { MODE_INFO, shuffleSettings, useShuffleSettings } from "../../queue/shuffle/settings";
import { queue, useQueueState } from "../../queue/useQueue";

/**
 * Picks how shuffle orders songs (Android): from a long press on the shuffle button, or the
 * mode shown under it. Picking one turns shuffle on in it; already on, "up next" is ordered
 * again (the songs you added stay first).
 */
export function ShuffleModeSheet({ onClose }: { onClose: () => void }) {
  const settings = useShuffleSettings();
  const q = useQueueState();
  const active = q.shuffle ? (q.shuffleState?.mode ?? settings.mode) : null;
  useBackToClose(true, onClose);

  const pick = (mode: ShuffleMode) => {
    shuffleSettings.set({ mode });
    if (q.shuffle) {
      if (mode !== active) queue.reshuffle();
    } else {
      queue.setShuffle(true);
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/50" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Shuffle mode"
        className="rounded-t-2xl bg-panel pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
        <p className="px-5 pb-1 pt-3 font-medium">Shuffle</p>
        <div role="radiogroup" aria-label="Shuffle mode" className="py-1">
          {SHUFFLE_MODES.map((mode) => {
            const available = AVAILABLE_MODES.has(mode);
            const checked = active === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={!available}
                onClick={() => pick(mode)}
                className="flex min-h-14 w-full items-start gap-3 px-5 py-3 text-left active:bg-raised disabled:opacity-45"
              >
                <span
                  aria-hidden="true"
                  className={`mt-1 h-4 w-4 shrink-0 rounded-full border-2 ${checked ? "border-brass bg-brass" : "border-muted"}`}
                />
                <span className="min-w-0">
                  <span className="block text-base">
                    {MODE_INFO[mode].name}
                    {!available && <span className="ml-2 text-xs text-muted">Coming soon</span>}
                  </span>
                  <span className="block text-sm text-muted">{MODE_INFO[mode].detail}</span>
                </span>
              </button>
            );
          })}
        </div>
        {q.shuffle && (
          <button type="button" onClick={() => (queue.setShuffle(false), onClose())} className="block min-h-12 w-full px-5 py-3 text-left text-base active:bg-raised">
            Turn shuffle off
          </button>
        )}
      </div>
    </div>
  );
}
