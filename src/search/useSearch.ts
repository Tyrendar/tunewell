import { useSyncExternalStore } from "react";
import { musicSource } from "../sources";
import { createSearchStore } from "./searchStore";

/** The app's single search store. */
export const searchStore = createSearchStore(musicSource);

export function useSearchState() {
  return useSyncExternalStore(searchStore.subscribe, searchStore.getState);
}
