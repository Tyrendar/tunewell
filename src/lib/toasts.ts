import { useSyncExternalStore } from "react";

export interface Toast {
  id: number;
  message: string;
  tone: "info" | "error";
  /** A button in the toast, such as Undo. */
  action?: { label: string; onSelect: () => void };
}

const VISIBLE_MS = 3500;
/** Long enough to reach for Undo. */
const ACTION_VISIBLE_MS = 6000;
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Short confirmations ("Added to Workout") and failures, shown above the player bar. */
export const toast = {
  show(message: string, tone: Toast["tone"] = "info", action?: Toast["action"]) {
    const item = { id: nextId++, message, tone, action };
    toasts = [...toasts.slice(-2), item]; // at most three at once
    emit();
    setTimeout(() => toast.dismiss(item.id), action ? ACTION_VISIBLE_MS : VISIBLE_MS);
  },
  dismiss(id: number) {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  },
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useToasts() {
  return useSyncExternalStore(subscribe, () => toasts);
}
