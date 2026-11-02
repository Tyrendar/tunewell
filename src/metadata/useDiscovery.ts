import { useEffect, useMemo, useState } from "react";
import { shuffleTaste } from "../queue/shuffle/taste";
import { artistsForYou, genreTaste, type ArtistPick, type TasteTag } from "./discovery";
import { metadataStore, useMetadata } from "./store";

/**
 * Your genre taste and the artists you might like (Android), from the taste profile and what
 * music info is known; they follow both as they change.
 */
export function useDiscovery(limit = 12): { taste: ReadonlyMap<string, TasteTag>; picks: ArtistPick[] } {
  const meta = useMetadata();
  const [profile, setProfile] = useState(shuffleTaste.profile());
  useEffect(() => {
    void metadataStore.load();
    void shuffleTaste.refresh().then(() => setProfile(shuffleTaste.profile()));
  }, []);
  return useMemo(() => {
    if (!profile) return { taste: new Map(), picks: [] };
    const taste = genreTaste(profile, metadataStore.tagsOf);
    return { taste, picks: artistsForYou(profile, meta.byKey, metadataStore.tagsOf, taste, { limit }) };
  }, [profile, meta, limit]);
}
