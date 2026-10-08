import { error as logError, warn as logWarn } from "@tauri-apps/plugin-log";

const text = (args: unknown[]) =>
  args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : safeJson(a))).join(" ");

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Sends UI warnings, errors and uncaught failures to the log files (alongside Rust's),
 * while still showing them in the developer console.
 */
export function startLogging(): () => void {
  const original = { error: console.error, warn: console.warn };
  const forward = (send: (m: string) => Promise<void>, args: unknown[]) => void send(`[ui] ${text(args)}`).catch(() => {});

  console.error = (...args: unknown[]) => {
    original.error(...args);
    forward(logError, args);
  };
  console.warn = (...args: unknown[]) => {
    original.warn(...args);
    forward(logWarn, args);
  };
  const onError = (e: ErrorEvent) => forward(logError, [`uncaught: ${e.message} at ${e.filename}:${e.lineno}`]);
  const onRejection = (e: PromiseRejectionEvent) => forward(logError, ["unhandled rejection:", e.reason]);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  return () => {
    console.error = original.error;
    console.warn = original.warn;
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
