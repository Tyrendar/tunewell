import { useSyncExternalStore } from "react";
import { favoritesApi } from "./favoritesApi";
import { createFavoritesStore } from "./favoritesStore";

export const favoritesStore = createFavoritesStore(favoritesApi);

export function useFavoritesState() {
  return useSyncExternalStore(favoritesStore.subscribe, favoritesStore.getState);
}
