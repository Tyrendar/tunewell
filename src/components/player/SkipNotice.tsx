import { useSkipNotice, sponsorBlock } from "../../player/useSponsorBlock";
import { UNDO_WINDOW_MS } from "../../player/sponsorBlock";
import { platform } from "../../platform";

/** After a SponsorBlock skip: what was skipped, and "Play it" for a moment (goes back and plays it). */
export function SkipNotice() {
  const notice = useSkipNotice();
  if (!notice) return null;
  return (
    <div
      role="status"
      className={`fixed left-1/2 z-50 -translate-x-1/2 overflow-hidden rounded-full bg-text text-ink shadow-xl shadow-black/40
        ${platform.isTouch ? "bottom-40" : "bottom-28"}`}
    >
      <div className="flex items-center gap-3 py-1.5 pl-4 pr-1.5 text-sm">
        <span className="whitespace-nowrap">Skipped {notice.category}</span>
        <button
          type="button"
          onClick={sponsorBlock.playSkipped}
          className="whitespace-nowrap rounded-full bg-brass px-3 py-1 font-semibold text-brass-ink"
        >
          Play it
        </button>
      </div>
      <span
        key={notice.until}
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brass"
        style={{ animation: `skip-window ${UNDO_WINDOW_MS}ms linear forwards` }}
      />
    </div>
  );
}
