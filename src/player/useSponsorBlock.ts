import { useSyncExternalStore } from "react";
import { settingsStore } from "../settings/settingsStore";
import { createSponsorBlock, fetchSkipSegments } from "./sponsorBlock";
import { player } from "./usePlayer";

/** The app's SponsorBlock (started with playback in settings/init; off in Settings > Playback). */
export const sponsorBlock = createSponsorBlock({
  player,
  segments: fetchSkipSegments,
  enabled: () => settingsStore.get()?.skipSponsors ?? true,
});

/** The "skipped" notice with its "Play it" button, while it's offered. */
export function useSkipNotice() {
  return useSyncExternalStore(sponsorBlock.subscribe, sponsorBlock.getNotice);
}
