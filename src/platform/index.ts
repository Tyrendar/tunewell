/**
 * Which platform the shared UI runs on. Shared code asks `platform` what it can do
 * instead of checking the OS itself, so platform differences stay in one place.
 */

/** The Android WebView always reports "Android" in its user agent. */
export const isAndroid = typeof navigator !== "undefined" && /\bAndroid\b/i.test(navigator.userAgent);

export const platform = {
  isAndroid,
  /** Touch-first UI: phone layout, tap to play, controls that don't rely on hover. */
  isTouch: isAndroid,
  /** Desktop: system tray, window minimize/startup behaviour, keyboard shortcuts. */
  hasTray: !isAndroid,
  hasKeyboardShortcuts: !isAndroid,
  /** Desktop: the cache folder can be moved (Android keeps it in app storage). */
  canChooseCacheLocation: !isAndroid,
  /** Android: download playlists for offline listening, and mark downloaded songs. */
  hasOfflineDownloads: isAndroid,
  /** Desktop: a notification per song. Android shows the media notification instead. */
  hasSongNotifications: !isAndroid,
  /** Name of the OS for "follow the system theme". */
  osName: isAndroid ? "Android" : "Windows",
  /** How the UI refers to the machine. */
  deviceName: isAndroid ? "device" : "computer",
} as const;
