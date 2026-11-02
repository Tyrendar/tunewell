import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

/**
 * Music info settings (Android), kept on this device: whether artists and songs are looked
 * up at all, and your own Last.fm API key (without one, only MusicBrainz is asked).
 */
export interface MetadataSettings {
  enabled: boolean;
  lastfmKey: string | null;
  /** Last.fm turned the key down: it's kept (you may fix it) but not sent again until changed. */
  lastfmKeyRejected: boolean;
}

export const METADATA_DEFAULTS: MetadataSettings = { enabled: true, lastfmKey: null, lastfmKeyRejected: false };

const KEY_FORMAT = /^[0-9a-f]{32}$/;

/** A Last.fm API key is 32 hexadecimal characters. */
export const isLastfmKey = (key: string) => KEY_FORMAT.test(key.trim());

export function parseMetadataSettings(raw: unknown): MetadataSettings {
  if (!raw || typeof raw !== "object") return METADATA_DEFAULTS;
  const r = raw as Record<string, unknown>;
  const key = typeof r.lastfmKey === "string" && isLastfmKey(r.lastfmKey) ? r.lastfmKey.trim() : null;
  return { enabled: r.enabled !== false, lastfmKey: key, lastfmKeyRejected: key !== null && r.lastfmKeyRejected === true };
}

export interface MetadataSettingsDeps {
  loadSaved(): Promise<unknown>;
  save(settings: MetadataSettings): Promise<unknown>;
}

export function createMetadataSettings(deps: MetadataSettingsDeps) {
  let state = METADATA_DEFAULTS;
  let loaded: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load(): Promise<void> {
      return (loaded ??= deps
        .loadSaved()
        .then((saved) => {
          state = parseMetadataSettings(saved);
          emit();
        })
        .catch((e) => console.warn("Couldn't read the music info settings:", e)));
    },
    async set(change: Partial<MetadataSettings>) {
      // A new key gets a fresh chance with Last.fm.
      const rejected = "lastfmKey" in change ? false : (change.lastfmKeyRejected ?? state.lastfmKeyRejected);
      state = parseMetadataSettings({ ...state, ...change, lastfmKeyRejected: rejected });
      emit();
      await deps.save(state);
    },
  };
}

export const metadataSettings = createMetadataSettings({
  loadSaved: () => invoke("state_get", { key: "metadata" }),
  save: (settings) => invoke("state_set", { key: "metadata", value: settings }),
});

export function useMetadataSettings() {
  return useSyncExternalStore(metadataSettings.subscribe, metadataSettings.getState);
}
