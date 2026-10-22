import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { nativeSession, player, playerActions } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import { settingsStore } from "../settings/settingsStore";
import { platform } from "../platform";
import { offline } from "../cache/offline";
import { connectMediaSession } from "./mediaSession";
import { connectSongNotifications } from "./notifications";
import { shortcutFor, type ShortcutAction } from "./shortcuts";
import { connectStartTimes } from "./startTimes";

const VOLUME_STEP = 0.1;

function run(action: ShortcutAction | "toggle" | "next" | "previous") {
  switch (action) {
    case "toggle":
      return void playerActions.togglePlay();
    case "next":
      return queue.next();
    case "previous":
      return queue.previous();
    case "volumeUp":
      return void playerActions.setVolume(player.getState().volume + VOLUME_STEP);
    case "volumeDown":
      return void playerActions.setVolume(player.getState().volume - VOLUME_STEP);
  }
}

/** Shows a notification, asking for permission the first time. Quietly does nothing if not allowed. */
async function notify(title: string, body: string) {
  try {
    let granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === "granted";
    if (granted) sendNotification({ title, body });
  } catch (e) {
    console.warn("Notifications unavailable:", e);
  }
}

/**
 * Connects playback to the operating system. Each part is independent and
 * optional: if one isn't available, the others and normal playback still work.
 */
export function startSystemIntegration(): () => void {
  const stops: (() => void)[] = [];
  const attempt = (name: string, connect: () => (() => void) | void) => {
    try {
      const stop = connect();
      if (stop) stops.push(stop);
    } catch (e) {
      console.warn(`System integration "${name}" unavailable:`, e);
    }
  };

  // Media controls, lock screen and media keys: Windows' (the browser's media session), or on
  // Android the native player's session (notification, lock screen, headset, car).
  attempt("media session", () => {
    const session = nativeSession ?? ("mediaSession" in navigator && typeof MediaMetadata !== "undefined" ? navigator.mediaSession : null);
    if (!session) return;
    return connectMediaSession(
      session,
      {
        getState: player.getState,
        subscribe: player.subscribe,
        play: playerActions.play,
        pause: playerActions.pause,
        seek: playerActions.seek,
        next: queue.next,
        previous: queue.previous,
      },
      // The native session takes the plain fields; the browser's wants a MediaMetadata.
      (init) => (nativeSession ? init : new MediaMetadata(init)),
    );
  });

  // Window title and tray tooltip: "Karma Police - Radiohead".
  attempt("now playing", () => {
    let shown: string | null | undefined;
    return player.subscribe(() => {
      const t = player.getState().track;
      const text = t ? [t.title, t.artist].filter(Boolean).join(" - ") : null;
      if (text !== shown) {
        shown = text;
        void invoke("system_now_playing", { text }).catch(() => {});
      }
    });
  });

  attempt("notifications", () => {
    if (!platform.hasSongNotifications) return;
    return connectSongNotifications({
      getState: player.getState,
      subscribe: player.subscribe,
      isEnabled: () => settingsStore.get()?.notifyOnSongChange ?? true,
      isInBackground: () => document.visibilityState === "hidden" || !document.hasFocus(),
      notify: (title, body) => void notify(title, body),
    });
  });

  attempt("start times", () => connectStartTimes(player));

  // Which songs are cached (Android: the "downloaded" marks; both: "Remove from cache").
  // Playing a song caches it too, so look again when a song starts and once it has had time
  // to finish downloading. Android also downloads what kept playlists are missing.
  attempt("offline marks", () => {
    void offline.refresh();
    if (platform.hasOfflineDownloads) {
      void offline.loadKept();
      void offline.sync().catch((e) => console.warn("Couldn't download the kept playlists:", e));
    }
    let playId = -1;
    let later: ReturnType<typeof setTimeout> | undefined;
    const stop = player.subscribe(() => {
      const s = player.getState();
      if (s.status !== "playing" || s.playId === playId) return;
      playId = s.playId;
      void offline.refresh();
      clearTimeout(later);
      later = setTimeout(() => void offline.refresh(), 30_000);
    });
    return () => {
      stop();
      clearTimeout(later);
    };
  });

  // Android: keep yt-dlp current without app updates (checks at most daily; see updates.py).
  // A minute after start, so it never competes with the first search or song.
  attempt("downloader updates", () => {
    if (!platform.isAndroid) return;
    const timer = setTimeout(() => void invoke("source_updates", { action: "auto" }).catch(() => {}), 60_000);
    return () => clearTimeout(timer);
  });

  // Android: the status and navigation bars follow the theme (colour behind them, icon shade).
  attempt("system bars", () => {
    if (!platform.isAndroid) return;
    const root = document.documentElement;
    let shown = "";
    const sync = () => {
      const color = getComputedStyle(root).getPropertyValue("--color-ink").trim();
      const light = root.dataset.theme === "light";
      if (!color || `${color}${light}` === shown) return;
      shown = `${color}${light}`;
      void invoke("system_bars", { color, light }).catch(() => {});
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  });

  attempt("keyboard shortcuts", () => {
    if (!platform.hasKeyboardShortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const action = shortcutFor(e);
      if (action) {
        e.preventDefault();
        run(action);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  attempt("tray", () => {
    if (!platform.hasTray) return;
    const pending = listen<string>("tray-action", (e) => {
      if (e.payload === "toggle" || e.payload === "next" || e.payload === "previous") run(e.payload);
    });
    return () => void pending.then((stop) => stop());
  });

  return () => stops.forEach((stop) => stop());
}
