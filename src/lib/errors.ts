import { platform } from "../platform";

/**
 * A readable message from anything that was thrown: an Error, an error from Rust
 * (a plain `{ code, message }` object, not an Error), a string, or something else.
 * On phones, technical messages are put in plain words (the original goes to the log).
 */
export function errorMessage(e: unknown): string {
  const raw = rawMessage(e);
  if (!platform.isTouch) return raw;
  const code = e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : undefined;
  const plain = plainMessage(raw, code);
  if (plain !== raw) console.warn("error shown as:", plain, "was:", raw);
  return plain;
}

function rawMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e && typeof (e as { message: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return String(e);
  }
}

/**
 * Plain words for technical messages, written to follow "Couldn't …: " (lower case, no full
 * stop). Messages already meant for people are kept.
 */
const PLAIN: [code: string | null, pattern: RegExp | null, message: string][] = [
  ["network", null, "no internet connection, or the service can't be reached"],
  [null, /couldn't reach|connection (refused|reset|aborted)|network ?error|failed to fetch|\bdns\b/i, "no internet connection, or the service can't be reached"],
  ["timeout", null, "it took too long; try again in a moment"],
  [null, /timed? ?out/i, "it took too long; try again in a moment"],
  [null, /isn't ready yet/i, "Tunewell is still starting; try again in a moment"],
  [null, /unexpected response|wasn't readable|answered \d{3}|bad gateway|service unavailable/i, "the service didn't answer properly; try again in a moment"],
  ["database", null, "something went wrong on this device; try again, or restart Tunewell if it keeps happening"],
  [null, /panicked|background task failed|\bipc\b|unwrap|traceback|\b(undefined|null)\b|^\{.*\}$/i, "something went wrong on this device; try again, or restart Tunewell if it keeps happening"],
];

/** Exported for tests: the plain version of a message (and its error code, from Rust). */
export function plainMessage(raw: string, code?: string): string {
  for (const [c, pattern, message] of PLAIN) {
    if ((c && c === code) || (pattern && pattern.test(raw))) return message;
  }
  return raw;
}
