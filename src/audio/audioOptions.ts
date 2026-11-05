import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

/**
 * Settings > Playback on Android: even out loudness between songs, and trim the silence at
 * songs' start and end.
 */
export interface AudioOptions {
  /** Plays every song at about the same loudness (YouTube's measure of each song). */
  normalizeLoudness: boolean;
  /** Leaves out silence at a song's start, and moves on at its silent end. */
  trimSilence: boolean;
}

export const AUDIO_OPTIONS_DEFAULTS: AudioOptions = { normalizeLoudness: true, trimSilence: false };

export interface AudioOptionsDeps {
  loadSaved(): Promise<unknown>;
  save(options: AudioOptions): Promise<unknown>;
}

function parse(value: unknown): AudioOptions {
  const v = (value ?? {}) as Partial<AudioOptions>;
  return {
    normalizeLoudness: typeof v.normalizeLoudness === "boolean" ? v.normalizeLoudness : AUDIO_OPTIONS_DEFAULTS.normalizeLoudness,
    trimSilence: typeof v.trimSilence === "boolean" ? v.trimSilence : AUDIO_OPTIONS_DEFAULTS.trimSilence,
  };
}

export function createAudioOptions(deps: AudioOptionsDeps) {
  let options = AUDIO_OPTIONS_DEFAULTS;
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: AudioOptions) => {
    options = next;
    listeners.forEach((l) => l());
  };
  const store = {
    getState: () => options,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= deps.loadSaved().then(
        (v) => set(parse(v)),
        () => {}, // unreadable: the defaults
      );
      return loading;
    },
    async change(patch: Partial<AudioOptions>) {
      await store.load();
      set({ ...options, ...patch });
      await deps.save(options);
    },
  };
  return store;
}

export const audioOptions = createAudioOptions({
  loadSaved: () => invoke("state_get", { key: "audio_options" }),
  save: (options) => invoke("state_set", { key: "audio_options", value: options }),
});

export function useAudioOptions() {
  return useSyncExternalStore(audioOptions.subscribe, audioOptions.getState);
}
