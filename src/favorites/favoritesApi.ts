import { invoke } from "@tauri-apps/api/core";
import { LibraryError } from "../library/libraryApi";
import type { LibraryTrack } from "../library/types";
import type { SourceTrack } from "../sources";

export interface FavoriteTrack extends LibraryTrack {
  favoritedAt: number;
}

export interface FavoritesApi {
  list(): Promise<FavoriteTrack[]>;
  add(track: SourceTrack): Promise<FavoriteTrack>;
  remove(track: SourceTrack): Promise<boolean>;
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
    throw new LibraryError(String(code ?? "database"), String(message ?? e));
  }
}

export const favoritesApi: FavoritesApi = {
  list: () => call("favorites_list"),
  add: (track) => call("favorites_add", { track }),
  remove: (track) => call("favorites_remove", { source: track.source, sourceId: track.sourceId }),
};
