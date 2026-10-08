import { invoke } from "@tauri-apps/api/core";
import { LibraryError } from "../library/libraryApi";

export interface CacheInfo {
  dir: string;
  isDefault: boolean;
  maxBytes: number;
  usedBytes: number;
  fileCount: number;
  /** Part of usedBytes that is downloads in progress. */
  partialBytes: number;
  /** Songs not played for this many days are removed (0: never). */
  expireDays: number;
  /** Playlists played or edited within this many days keep their songs. */
  playlistInUseDays: number;
  protectedCount: number;
  protectedBytes: number;
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
    throw new LibraryError(String(code ?? "database"), String(message ?? e));
  }
}

export const cacheApi = {
  info: () => call<CacheInfo>("cache_get_info"),
  setMaxBytes: (maxBytes: number) => call<CacheInfo>("cache_set_max_bytes", { maxBytes }),
  setExpireDays: (days: number) => call<CacheInfo>("cache_set_expire_days", { days }),
  /** null: back to the default location. */
  setLocation: (location: string | null) => call<CacheInfo>("cache_set_location", { location }),
  clear: () => call<CacheInfo>("cache_clear"),
};
