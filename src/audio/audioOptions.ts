import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

/** Audio quality: high (about 160 kbps), normal (about 70), low (about 50: a third of the data). */
export type AudioQuality = "high" | "normal" | "low";
const QUALITIES: AudioQuality[] = ["high", "normal", "low"];

/**
 * Settings > Playback on Android: even out loudness between songs, trim the silence at songs'
 * start and end, and the audio quality on Wi-Fi and on mobile data.
 */
export interface AudioOptions {
  /** Plays every song at about the same loudness (YouTube's measure of each song). */
  normalizeLoudness: boolean;
  /** Leaves out silence at a song's start, and moves on at its silent end. */
  trimSilence: boolean;
  /** Quality on Wi-Fi, and on mobile data (any metered network). */
  qualityWifi: AudioQuality;
  qualityMobile: AudioQuality;
  /** On mobile data: low quality, and the next song isn't fetched ahead of time. */
  dataSaver: boolean;
  /** Start playing when headphones (wired, USB) or a Bluetooth device (car, speaker, earbuds) connect. */
  resumeOnWired: boolean;
  resumeOnBluetooth: boolean;
  /** Songs follow each other without a gap (live albums, DJ mixes). */
  gapless: boolean;
  /** Seconds the end of a song and the start of the next overlap (0: none). Never inside an album. */
  crossfadeSec: number;
}

export const AUDIO_OPTIONS_DEFAULTS: AudioOptions = {
  normalizeLoudness: true, trimSilence: false, qualityWifi: "high", qualityMobile: "high", dataSaver: false,
  resumeOnWired: false, resumeOnBluetooth: false, gapless: true, crossfadeSec: 0,
};

/** Crossfade lengths offered (seconds). */
export const CROSSFADE_CHOICES = [0, 2, 4, 6, 8, 10, 12];

/** The quality to play in on this network. */
export function qualityFor(o: AudioOptions, metered: boolean): AudioQuality {
  if (!metered) return o.qualityWifi;
  return o.dataSaver ? "low" : o.qualityMobile;
}

export interface AudioOptionsDeps {
  loadSaved(): Promise<unknown>;
  save(options: AudioOptions): Promise<unknown>;
}

function parse(value: unknown): AudioOptions {
  const v = (value ?? {}) as Partial<AudioOptions>;
  return {
    normalizeLoudness: typeof v.normalizeLoudness === "boolean" ? v.normalizeLoudness : AUDIO_OPTIONS_DEFAULTS.normalizeLoudness,
    trimSilence: typeof v.trimSilence === "boolean" ? v.trimSilence : AUDIO_OPTIONS_DEFAULTS.trimSilence,
    qualityWifi: QUALITIES.includes(v.qualityWifi as AudioQuality) ? v.qualityWifi! : AUDIO_OPTIONS_DEFAULTS.qualityWifi,
    qualityMobile: QUALITIES.includes(v.qualityMobile as AudioQuality) ? v.qualityMobile! : AUDIO_OPTIONS_DEFAULTS.qualityMobile,
    dataSaver: typeof v.dataSaver === "boolean" ? v.dataSaver : AUDIO_OPTIONS_DEFAULTS.dataSaver,
    resumeOnWired: typeof v.resumeOnWired === "boolean" ? v.resumeOnWired : false,
    resumeOnBluetooth: typeof v.resumeOnBluetooth === "boolean" ? v.resumeOnBluetooth : false,
    gapless: typeof v.gapless === "boolean" ? v.gapless : true,
    crossfadeSec: CROSSFADE_CHOICES.includes(v.crossfadeSec as number) ? v.crossfadeSec! : 0,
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
