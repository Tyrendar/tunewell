import { invoke } from "@tauri-apps/api/core";
import { platform } from "../platform";
import type { SourceTrack } from "../sources/types";

/** A strong sign of liking a song that isn't a play (recorded on Android, for the taste profile). */
export type Intent = "search_play" | "play_next" | "queue_add";

/** Records it in the background; failing to only loses one signal. */
export function recordIntent(track: SourceTrack, kind: Intent) {
  if (!platform.isAndroid) return;
  void invoke("taste_intent", { track, kind }).catch((e) => console.warn("Couldn't record a taste signal:", e));
}
