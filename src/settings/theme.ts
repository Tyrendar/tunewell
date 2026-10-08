import type { ThemeSetting } from "./settingsStore";

/** Remembered by the web view so the first frame is already in the right colours (index.html). */
export const THEME_CACHE_KEY = "tunewell.theme";

export function resolveTheme(setting: ThemeSetting, systemPrefersLight: boolean): "dark" | "light" {
  if (setting === "system") return systemPrefersLight ? "light" : "dark";
  return setting;
}

let stopFollowingSystem: (() => void) | null = null;

/** Applies a theme setting to the page; "system" keeps following Windows' app mode. */
export function applyTheme(setting: ThemeSetting) {
  stopFollowingSystem?.();
  stopFollowingSystem = null;
  const query = window.matchMedia("(prefers-color-scheme: light)");
  const apply = () => {
    const theme = resolveTheme(setting, query.matches);
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_CACHE_KEY, theme);
    } catch {
      // Storage unavailable: the theme still applies, the next start may briefly use dark.
    }
  };
  apply();
  if (setting === "system") {
    query.addEventListener("change", apply);
    stopFollowingSystem = () => query.removeEventListener("change", apply);
  }
}
