export type ShortcutAction = "toggle" | "next" | "previous" | "volumeUp" | "volumeDown";

/** Keyboard shortcuts, for showing in Settings. */
export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: "Space", action: "Play / pause" },
  { keys: "Ctrl + →", action: "Next song" },
  { keys: "Ctrl + ←", action: "Previous song (or restart)" },
  { keys: "Ctrl + ↑ / ↓", action: "Volume up / down" },
  { keys: "Media keys", action: "Play / pause, next, previous (also when Tunewell isn't focused)" },
];

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}

/** Elements where keys belong to the element itself (typing, activating, choosing). */
const OWN_KEYS = 'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]';
/** Elements that Space activates. */
const SPACE_ACTIVATES = 'button, a[href], [role="button"], [role="option"], [role="tab"], [role="radio"], [role="switch"], [role="listbox"]';

/** Which shortcut a key press is, or null to leave it alone. */
export function shortcutFor(e: KeyLike): ShortcutAction | null {
  const el = e.target instanceof Element ? e.target : null;
  if (el?.closest(OWN_KEYS)) return null;
  const ctrl = e.ctrlKey || e.metaKey;

  if (e.key === " " && !ctrl && !e.altKey && !e.shiftKey) {
    return el?.closest(SPACE_ACTIVATES) ? null : "toggle";
  }
  if (ctrl && !e.altKey && !e.shiftKey) {
    switch (e.key) {
      case "ArrowRight":
        return "next";
      case "ArrowLeft":
        return "previous";
      case "ArrowUp":
        return "volumeUp";
      case "ArrowDown":
        return "volumeDown";
    }
  }
  return null;
}
