import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import { toast } from "../lib/toasts";
import type { TagKind } from "../metadata/tags";

/** A genre you said you like (on "Your taste"), as music info names it. */
export interface LikedGenre {
  tag: string;
  kind: TagKind;
}

export interface LikedGenresDeps {
  loadSaved(): Promise<unknown>;
  save(genres: LikedGenre[]): Promise<void>;
}

function parse(value: unknown): LikedGenre[] {
  if (!Array.isArray(value)) return [];
  return value.filter((g): g is LikedGenre => !!g && typeof g.tag === "string" && typeof g.kind === "string");
}

/** The genres you like (Android): they count toward your taste with what you play. */
export function createLikedGenres(deps: LikedGenresDeps) {
  let genres: LikedGenre[] = [];
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: LikedGenre[]) => {
    genres = next;
    listeners.forEach((l) => l());
  };

  const store = {
    getState: () => genres,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= deps.loadSaved().then(
        (v) => set(parse(v)),
        () => set([]), // unreadable: none
      );
      return loading;
    },
    has: (tag: string) => genres.some((g) => g.tag === tag),
    async toggle(genre: LikedGenre) {
      await store.load();
      set(store.has(genre.tag) ? genres.filter((g) => g.tag !== genre.tag) : [...genres, genre]);
      await deps.save(genres).catch((e) => toast.show(`Couldn't save the genres you like: ${errorMessage(e)}`));
    },
  };
  return store;
}

export const likedGenres = createLikedGenres({
  loadSaved: () => invoke("state_get", { key: "liked_genres" }),
  save: (genres) => invoke("state_set", { key: "liked_genres", value: genres }),
});

export function useLikedGenres() {
  return useSyncExternalStore(likedGenres.subscribe, likedGenres.getState);
}
