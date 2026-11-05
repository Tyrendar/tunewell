import { invoke } from "@tauri-apps/api/core";
import { toast } from "../lib/toasts";
import { platform } from "../platform";
import { deviceWatch, fxOutput, nativeElement, networkWatch, player, soundOutput, trimOutput } from "../player/usePlayer";
import { networkPolicy } from "../audio/networkPolicy";
import { tauriResolver } from "../player/tauriResolver";
import * as Q from "../queue/queue";
import { connectPersistence, parseSaved, restorePlayback } from "../queue/persistence";
import { connectPrefetch } from "../queue/prefetch";
import { connectRecovery } from "../queue/recovery";
import { queue } from "../queue/useQueue";
import { sponsorBlock } from "../player/useSponsorBlock";
import { recentPlays } from "../queue/recentPlays";
import { libraryApi } from "../library/libraryApi";
import { settingsStore, type Settings } from "./settingsStore";
import { applyStartupSettings, rememberQueueModes } from "./startup";
import { applyTheme } from "./theme";

/** Puts back the queue and position from the last run (shown, not loaded). */
async function restoreLastSession() {
  void recentPlays.load(libraryApi.history);
  try {
    const saved = parseSaved(await invoke("state_get", { key: "playback" }));
    if (saved) restorePlayback(saved, queue, player);
  } catch (e) {
    console.warn("Couldn't restore the last queue:", e);
  }
}

/** Keeps playback going after failures, and saves the queue as it changes. */
function startReliability(): () => void {
  // Android: the equalizer's settings reach the native player's audio engine (also after a reload).
  if (__EQUALIZER__ && fxOutput) {
    const output = fxOutput;
    void Promise.all([import("../audio/audioFx"), import("../audio/eqStore")])
      .then(([{ audioFx }, { eqStore }]) => {
        audioFx.connect(output);
        return eqStore.load();
      })
      .catch((e) => console.warn("Couldn't start the equalizer:", e));
  }
  // Android: the shuffle mode and its settings, as last set; your taste, for Smart Shuffle.
  if (platform.isAndroid) {
    void import("../queue/shuffle/settings")
      .then(({ shuffleSettings }) => shuffleSettings.load())
      .catch((e) => console.warn("Couldn't load the shuffle settings:", e));
    void import("../queue/shuffle/taste").then(({ shuffleTaste }) => shuffleTaste.refresh());
  }
  // Android: learning from how recommendations go (played, skipped, saved).
  let stopLearning = () => {};
  if (platform.isAndroid) {
    void Promise.all([import("../recommendations/connectLearning"), import("../queue/shuffle/taste")])
      .then(([{ connectLearning }, { shuffleTaste }]) => (stopLearning = connectLearning(shuffleTaste.profile)))
      .catch((e) => console.warn("Couldn't start learning from recommendations:", e));
  }
  // Android: music info (genres, moods, similar artists) looked up in the background.
  let stopMetadata = () => {};
  if (platform.isAndroid) {
    void import("../metadata/connect")
      .then(({ connectMetadata }) => (stopMetadata = connectMetadata()))
      .catch((e) => console.warn("Couldn't start the music info lookups:", e));
  }
  // Android: volume levelling between songs, and trimming their silence (Settings > Playback).
  let stopAudioOptions = () => {};
  if (__EQUALIZER__ && trimOutput && nativeElement && networkWatch) {
    const trim = trimOutput;
    const element = nativeElement;
    const net = networkWatch;
    void import("../audio/connectAudioOptions")
      .then(({ connectAudioOptions }) => {
        stopAudioOptions = connectAudioOptions({
          current: () => player.getState().track,
          subscribe: player.subscribe,
          trim: (enabled) => {
            element.trimSilentEnd = enabled;
            void trim(enabled).catch((e) => console.warn("Couldn't set Trim silence:", e));
          },
          quality: (quality) => void invoke("player_audio_quality", { quality }).catch((e) => console.warn("Couldn't set the audio quality:", e)),
          metered: net.metered,
          onMeteredChange: net.onChange,
        });
      })
      .catch((e) => console.warn("Couldn't start the audio options:", e));
  }
  // Android: gapless playback and crossfade (the next song is told to the player near the end).
  let stopTransitions = () => {};
  if (__EQUALIZER__ && nativeElement) {
    const element = nativeElement;
    void Promise.all([import("../audio/transitions"), import("../audio/audioOptions")])
      .then(([{ connectTransitions }, { audioOptions }]) => {
        void audioOptions.load();
        stopTransitions = connectTransitions({ player, queue, element, resolve: (track) => tauriResolver.resolve(track), options: audioOptions.getState });
      })
      .catch((e) => console.warn("Couldn't start gapless playback:", e));
  }
  // Android: carry on playing when headphones or a Bluetooth device connect (if turned on).
  if (__EQUALIZER__ && deviceWatch) {
    const watch = deviceWatch;
    void Promise.all([import("../audio/autoResume"), import("../audio/audioOptions")])
      .then(([{ connectAutoResume }, { audioOptions }]) => {
        void audioOptions.load();
        connectAutoResume(watch, audioOptions.getState, player);
      })
      .catch((e) => console.warn("Couldn't start auto-resume:", e));
  }
  // Android: podcasts: where episodes got to, each show's speed, chapters, new episodes of your shows.
  let stopPodcasts = () => {};
  if (platform.isAndroid) {
    void import("../podcasts/connect")
      .then(({ connectPodcasts }) => (stopPodcasts = connectPodcasts(player, (message) => toast.show(message))))
      .catch((e) => console.warn("Couldn't start podcasts:", e));
  }
  // Android: speed, pitch, reverb and vocal removal, as last set.
  if (__EQUALIZER__ && soundOutput) {
    const output = soundOutput;
    void import("../audio/soundFx")
      .then(({ connectSoundFx }) => connectSoundFx(output))
      .catch((e) => console.warn("Couldn't start the sound effects:", e));
  }
  const stopRecovery = connectRecovery({
    player,
    queue: {
      currentId: () => Q.current(queue.getState())?.uid ?? null,
      canAutoSkip: queue.canAutoSkip,
      skipCurrent: queue.skipCurrent,
    },
    notify: (message) => toast.show(message),
  });
  const persistence = connectPersistence(queue, player, (value) => {
    void invoke("state_set", { key: "playback", value }).catch((e) => console.warn("Couldn't save the queue:", e));
  });
  // Skip sponsor reads and the like (SponsorBlock).
  const stopSponsorBlock = sponsorBlock.start();
  // Fetch the next song ahead of time so it starts without a pause.
  const stopPrefetch = connectPrefetch(player, queue, (track) => {
    if (networkPolicy.savingData()) return; // data saver, on mobile data
    void invoke("player_prefetch", { track }).catch((e) => console.warn("Prefetch failed:", e));
  });
  // Save at once when the window is hidden or closing (position otherwise saved every few seconds).
  const flushIfHidden = () => document.visibilityState === "hidden" && persistence.flush();
  document.addEventListener("visibilitychange", flushIfHidden);
  // Android: back in the app at another time of day, recommendations for it.
  const onResume = () => {
    if (document.visibilityState === "visible") {
      void import("../recommendations/store").then(({ recommendationsStore }) => recommendationsStore.resumed());
    }
  };
  if (platform.isAndroid) document.addEventListener("visibilitychange", onResume);
  window.addEventListener("pagehide", persistence.flush);
  return () => {
    stopMetadata();
    stopAudioOptions();
    stopPodcasts();
    stopTransitions();
    stopLearning();
    stopRecovery();
    stopSponsorBlock();
    stopPrefetch();
    persistence.stop();
    document.removeEventListener("visibilitychange", flushIfHidden);
    document.removeEventListener("visibilitychange", onResume);
    window.removeEventListener("pagehide", persistence.flush);
  };
}

/**
 * Startup: loads settings, restores the last queue, applies the startup settings
 * (theme, volume, shuffle/repeat), starts saving and recovery, then asks Rust to
 * show the window. The window is shown even if any of this fails.
 */
export async function initSettings(): Promise<() => void> {
  const stops: (() => void)[] = [];
  let settings: Settings | null = null;
  try {
    settings = await settingsStore.load();
    applyTheme(settings.theme);
  } catch (e) {
    console.error("Couldn't load settings; using defaults:", e);
  }

  // Independent of settings: the queue comes back and is saved even if settings failed.
  await restoreLastSession();
  if (settings) applyStartupSettings(settings, { player, queue });
  try {
    stops.push(startReliability());
  } catch (e) {
    console.error("Couldn't start saving/recovery:", e);
  }

  if (settings) {
    stops.push(rememberQueueModes(queue, (name, value) => void settingsStore.set(name, value as never).catch(() => {})));
    // Theme changes in Settings apply immediately.
    let theme = settings.theme;
    stops.push(
      settingsStore.subscribe(() => {
        const next = settingsStore.get()?.theme;
        if (next && next !== theme) applyTheme((theme = next));
      }),
    );
  }

  // Apply the theme's styles now (reading layout forces it), then show the window. Don't wait
  // for animation frames: browsers pause them in hidden windows, and this window stays hidden
  // until app_ready, so that wait would only end at Rust's 5-second safety net. The very first
  // frame is covered by the window background Rust sets to the theme before showing it.
  void document.documentElement.offsetHeight;
  void invoke("app_ready").catch(() => {});
  return () => stops.forEach((stop) => stop());
}
