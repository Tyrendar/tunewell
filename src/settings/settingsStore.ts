import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import type { RepeatMode } from "../queue/queue";

export type ThemeSetting = "dark" | "light" | "system";
export type StartMode = "off" | "remember";

/** Mirrors the Rust settings list (settings.rs SPECS). */
export interface Settings {
  minimizeToTray: boolean;
  notifyOnSongChange: boolean;
  startMinimized: boolean;
  theme: ThemeSetting;
  defaultVolume: number; // 0..100
  shuffleOnStart: StartMode;
  repeatOnStart: StartMode;
  /** Skip sponsor reads and the like (SponsorBlock). */
  skipSponsors: boolean;
  lastShuffle: boolean;
  lastRepeat: RepeatMode;
}

export interface SettingsBackend {
  getAll(): Promise<Settings>;
  set<K extends keyof Settings>(name: K, value: Settings[K]): Promise<Settings>;
}

export const tauriSettingsBackend: SettingsBackend = {
  getAll: () => invoke<Settings>("settings_get"),
  set: (name, value) => invoke<Settings>("settings_set", { name, value }),
};

/** Settings, stored by the Rust side. Changes show at once and are reverted if saving fails. */
export function createSettingsStore(backend: SettingsBackend) {
  let state: Settings | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load(): Promise<Settings> {
      state = await backend.getAll();
      emit();
      return state;
    },
    /** Rethrows on failure (after reverting) so the caller can say what went wrong. */
    async set<K extends keyof Settings>(name: K, value: Settings[K]) {
      const before = state;
      if (state) {
        state = { ...state, [name]: value };
        emit();
      }
      try {
        state = await backend.set(name, value);
      } catch (e) {
        state = before;
        throw e;
      } finally {
        emit();
      }
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;

export const settingsStore = createSettingsStore(tauriSettingsBackend);

export function useSettings() {
  return useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
}
