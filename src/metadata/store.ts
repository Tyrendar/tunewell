import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { artistKey } from "../recommendations/profile";
import { ancestors, inferredFromCountry, inferredFromName, kindOf, normalizeTag, tagLabel, type Tag, type TagKind } from "./tags";

/**
 * What's known about artists (Android): the tags lookups found, your corrections, and what
 * can be inferred, combined into each artist's tags and a short style ("Dark · Persian rap").
 *
 * Your corrections win: a tag you added always applies, one you removed never does.
 * An artist with no genres of its own borrows them from its similar artists (as far as
 * those are known), marked as such.
 */

/** As saved (Rust db::meta::ArtistMeta). */
export interface ArtistMeta {
  key: string;
  name: string;
  mbid: string | null;
  sameAs: string | null;
  country: string | null;
  fetchedAt: number | null;
  tags: Tag[];
  similar: { key: string; name: string; match: number }[];
}

/** One of an artist's tags, all sources combined. */
export interface ArtistTag {
  tag: string;
  kind: TagKind;
  weight: number;
  /** "you" when you added it; "similar" when borrowed from similar artists. */
  from: string[];
}

const USER = "user";
/** Borrowed tags weigh this much of what the similar artists have. */
const BORROWED = 0.6;
const SHOWN_MIN = 0.25;

export function effectiveTags(key: string, name: string, all: ReadonlyMap<string, ArtistMeta>): ArtistTag[] {
  const own = ownTags(key, all);
  const removed = new Set(own.filter((t) => t.source === USER && t.weight === 0).map((t) => t.tag));
  const tags = new Map<string, ArtistTag>();
  const add = (t: Tag, weight = t.weight, from = t.source) => {
    if (removed.has(t.tag) || weight <= 0) return;
    const had = tags.get(t.tag);
    const label = from === USER ? "you" : from;
    if (!had) tags.set(t.tag, { tag: t.tag, kind: t.kind, weight, from: [label] });
    else {
      had.weight = Math.max(had.weight, weight);
      if (!had.from.includes(label)) had.from.push(label);
    }
  };
  own.forEach((t) => add(t));
  const meta = all.get(key);
  [...inferredFromName(name || meta?.name || ""), ...inferredFromCountry(meta?.country)].forEach((t) => add(t));

  // No genre of its own: borrowed from similar artists, in proportion to how similar.
  if (![...tags.values()].some((t) => t.kind === "genre")) {
    const borrowed = new Map<string, { tag: Tag; sum: number }>();
    let total = 0;
    for (const s of meta?.similar ?? []) {
      const theirs = ownTags(s.key, all).filter((t) => t.source !== USER || t.weight > 0);
      if (theirs.length === 0) continue;
      total += s.match;
      for (const t of theirs) {
        const b = borrowed.get(t.tag) ?? { tag: t, sum: 0 };
        b.sum += s.match * t.weight;
        borrowed.set(t.tag, b);
      }
    }
    for (const { tag, sum } of borrowed.values()) {
      if (total > 0 && tag.kind !== "era") add(tag, Math.round((BORROWED * sum * 1000) / total) / 1000, "similar");
    }
  }
  return [...tags.values()].sort((a, b) => b.weight - a.weight);
}

/** The artist's own tags (found or corrected), including those under another spelling of its name. */
function ownTags(key: string, all: ReadonlyMap<string, ArtistMeta>): Tag[] {
  const meta = all.get(key);
  const other = meta?.sameAs ? all.get(meta.sameAs) : undefined;
  return [...(meta?.tags ?? []), ...(other?.tags ?? []).filter((t) => t.source !== USER)];
}

/**
 * A short description: the strongest mood and the most specific strong genre
 * ("Dark · Persian rap"), or just the genre; null when nothing is known.
 */
export function styleOf(tags: ArtistTag[]): string | null {
  const genres = tags.filter((t) => t.kind === "genre" && t.weight >= SHOWN_MIN);
  // A subgenre beats its parent unless the parent is much stronger.
  const genre = genres.sort((a, b) => b.weight * (1 + 0.3 * ancestors(b.tag).length) - a.weight * (1 + 0.3 * ancestors(a.tag).length))[0];
  const mood = tags.find((t) => t.kind === "mood" && t.weight >= SHOWN_MIN);
  if (!genre) return mood ? tagLabel(mood.tag) : null;
  return mood ? `${tagLabel(mood.tag)} · ${tagLabel(genre.tag)}` : tagLabel(genre.tag);
}

export interface MetadataState {
  loaded: boolean;
  byKey: ReadonlyMap<string, ArtistMeta>;
}

export interface MetadataDeps {
  artists(): Promise<ArtistMeta[]>;
  userTag(key: string, name: string, tag: string, kind: TagKind, on: boolean | null): Promise<void>;
}

export function createMetadataStore(deps: MetadataDeps) {
  let state: MetadataState = { loaded: false, byKey: new Map() };
  const listeners = new Set<() => void>();
  const set = (next: MetadataState) => {
    state = next;
    listeners.forEach((l) => l());
  };
  let loading: Promise<void> | null = null;

  const store = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads everything known (again: after a lookup or a correction). */
    reload(): Promise<void> {
      return (loading ??= deps
        .artists()
        .then((list) => set({ loaded: true, byKey: new Map(list.map((a) => [a.key, a])) }))
        .catch((e) => console.warn("Couldn't read music info:", e))
        .finally(() => (loading = null)));
    },
    load(): Promise<void> {
      return state.loaded ? Promise.resolve() : store.reload();
    },
    tagsOf(name: string): ArtistTag[] {
      return effectiveTags(artistKey(name), name, state.byKey);
    },
    /**
     * Your correction on an artist: `on` adds the tag (typed freely: "dark", "Persian rap"),
     * false removes it, null takes your correction back. Throws if the tag isn't about music.
     */
    async correct(name: string, rawTag: string, on: boolean | null) {
      const tag = normalizeTag(rawTag);
      // Something new you type is a genre unless it's clearly a scene, mood or era.
      const kind = kindOf(tag) ?? (tag ? "genre" : null);
      if (!kind) throw new Error("Type a genre, mood or scene.");
      await deps.userTag(artistKey(name), name, tag, kind, on);
      await store.reload();
    },
  };
  return store;
}

export const metadataStore = createMetadataStore({
  artists: () => invoke<ArtistMeta[]>("metadata_artists"),
  userTag: (key, name, tag, kind, on) => invoke("metadata_user_tag", { key, name, tag, kind, on }),
});

export function useMetadata() {
  return useSyncExternalStore(metadataStore.subscribe, metadataStore.getState);
}
