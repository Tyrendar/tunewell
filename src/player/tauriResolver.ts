import { invoke } from "@tauri-apps/api/core";
import type { SourceTrack } from "../sources";
import { toSourceError } from "../sources/tauriSource";
import type { AudioResolver } from "./types";

interface PreparedAudio {
  /** Local stream URL: plays while the track downloads, or from the finished file. */
  url: string;
  cached: boolean;
}

/** Asks the Rust side to make the track playable (from the cache, or streaming while it downloads). */
export const tauriResolver: AudioResolver = {
  async resolve(track: SourceTrack) {
    try {
      // The whole track: its title and artist name the cached file.
      const prepared = await invoke<PreparedAudio>("player_prepare", { track });
      return { url: prepared.url, cached: prepared.cached };
    } catch (e) {
      throw toSourceError(e);
    }
  },
  async invalidate(track: SourceTrack) {
    await invoke("player_invalidate", { source: track.source, sourceId: track.sourceId });
  },
};
