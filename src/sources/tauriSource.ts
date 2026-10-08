import { invoke } from "@tauri-apps/api/core";
import { SourceError, type MusicSource, type SourceErrorCode, type SearchAll } from "./types";

const KNOWN_CODES: SourceErrorCode[] = [
  "unavailable",
  "network",
  "blocked",
  "timeout",
  "not_found",
  "invalid_request",
  "source",
  "superseded",
];

/** Turns whatever a rejected invoke produced into a SourceError. */
export function toSourceError(error: unknown): SourceError {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const { code, message } = error as { code: unknown; message: unknown };
    const known = KNOWN_CODES.includes(code as SourceErrorCode) ? (code as SourceErrorCode) : "source";
    return new SourceError(known, String(message));
  }
  // Not from our commands (e.g. running in a plain browser without Tauri).
  return new SourceError("unavailable", error instanceof Error ? error.message : String(error));
}

/** MusicSource backed by the Rust commands `source_search` / `source_get_track`. */
export const tauriSource: MusicSource = {
  async searchAll(query) {
    try {
      return await invoke<SearchAll>("source_search_all", { query });
    } catch (e) {
      throw toSourceError(e);
    }
  },
  async search(query) {
    try {
      return await invoke("source_search", { query });
    } catch (e) {
      throw toSourceError(e);
    }
  },
  async getTrack(sourceId) {
    try {
      return await invoke("source_get_track", { sourceId });
    } catch (e) {
      throw toSourceError(e);
    }
  },
};
