import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toSourceError } from "../sources/tauriSource";
import type { SourceError, SourceTrack } from "../sources/types";

/**
 * Words to read along with what's playing: a song's lyrics, or the subtitles of anything
 * else (podcasts, talks, video essays), from YouTube Music and YouTube. Timed lines follow
 * the playback; tapping one goes there.
 */

/** Mirrors Rust Lyrics. */
export interface Lyrics {
  /** "lyrics", "subtitles" (written by people) or "captions" (YouTube's automatic ones). */
  kind: "lyrics" | "subtitles" | "captions";
  synced: boolean;
  lines: LyricLine[];
  source: string | null;
  language: string | null;
  languages: SubtitleLanguage[];
}

export interface LyricLine {
  /** Milliseconds; null for lyrics without timing. */
  startMs: number | null;
  endMs: number | null;
  text: string;
}

export interface SubtitleLanguage {
  code: string;
  name: string;
  auto: boolean;
}

/** Lyrics kept for the session (they don't change), per song and language. */
const MAX_KEPT = 60;
const kept = new Map<string, Promise<Lyrics>>();

export function getLyrics(track: Pick<SourceTrack, "source" | "sourceId">, language: string | null = null): Promise<Lyrics> {
  const key = `${track.source}:${track.sourceId}:${language ?? ""}`;
  const found = kept.get(key);
  if (found) return found;
  const loading = invoke<Lyrics>("player_lyrics", { sourceId: track.sourceId, language }).catch((e) => {
    const error = toSourceError(e);
    // Only "there are none" is kept: offline or a hiccup may work next time.
    if (error.code !== "not_found") kept.delete(key);
    throw error;
  });
  kept.set(key, loading);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return loading;
}

/** The line being sung or said at `positionMs` (the last one started), or -1 before the first. */
export function currentLine(lines: LyricLine[], positionMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lines[mid].startMs ?? Infinity;
    if (start <= positionMs) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** What the panel says it shows: "Lyrics · Musixmatch", "Subtitles · English", ... */
export function describeLyrics(l: Lyrics): string {
  const what = l.kind === "lyrics" ? "Lyrics" : l.kind === "captions" ? "Automatic captions" : "Subtitles";
  return l.source ? `${what} · ${l.source}` : what;
}

export type LyricsState =
  | { status: "loading" }
  | { status: "ready"; lyrics: Lyrics }
  | { status: "error"; error: SourceError };

/** The track's lyrics (or the chosen subtitles), loaded while shown. `retry` asks again. */
export function useLyrics(track: SourceTrack, language: string | null): [LyricsState, () => void] {
  const [attempt, setAttempt] = useState(0);
  const key = `${track.source}:${track.sourceId}:${language ?? ""}:${attempt}`;
  const [state, setState] = useState<{ key: string; value: LyricsState }>({ key, value: { status: "loading" } });
  useEffect(() => {
    let cancelled = false;
    setState({ key, value: { status: "loading" } });
    getLyrics(track, language).then(
      (lyrics) => !cancelled && setState({ key, value: { status: "ready", lyrics } }),
      (error) => !cancelled && setState({ key, value: { status: "error", error: toSourceError(error) } }),
    );
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names the track and language
  return [state.key === key ? state.value : { status: "loading" }, () => setAttempt((a) => a + 1)];
}

/** Whether lyrics are shown: kept across songs until switched off. */
let shown = false;
const listeners = new Set<() => void>();

export const lyricsMode = {
  get: () => shown,
  set(on: boolean) {
    if (on === shown) return;
    shown = on;
    listeners.forEach((l) => l());
  },
  toggle: () => lyricsMode.set(!shown),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useLyricsMode() {
  return useSyncExternalStore(lyricsMode.subscribe, lyricsMode.get);
}
