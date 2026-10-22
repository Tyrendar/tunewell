import { useEffect, useRef, useState } from "react";
import { currentLine, describeLyrics, useLyrics, type Lyrics } from "../../player/lyrics";
import { playerActions, usePlayerState } from "../../player/usePlayer";
import type { SourceTrack } from "../../sources/types";
import { SelectBox } from "../settings/controls";

/** After the person scrolls the lines themselves, following the playback waits this long. */
const FOLLOW_PAUSE_MS = 4000;

const MESSAGES: Record<string, string> = {
  not_found: "No lyrics or subtitles for this.",
  network: "Couldn't reach YouTube for the lyrics.",
  timeout: "YouTube took too long to answer.",
  blocked: "YouTube refused to send the lyrics right now.",
};

/**
 * The playing track's lyrics or subtitles. Timed lines follow the playback (the current one
 * stands out and stays in view); tapping one plays from there. `size`: the phone's full-screen
 * player reads larger than the desktop's panel.
 */
export function LyricsView({ track, size = "normal", className = "" }: { track: SourceTrack; size?: "normal" | "large"; className?: string }) {
  const [language, setLanguage] = useState<{ id: string; code: string | null }>({ id: track.sourceId, code: null });
  const chosen = language.id === track.sourceId ? language.code : null;
  const [state, retry] = useLyrics(track, chosen);

  return (
    <div className={`flex min-h-0 flex-col ${className}`}>
      {state.status === "loading" && <p className="m-auto p-4 text-sm text-muted">Looking for lyrics…</p>}
      {state.status === "error" && (
        <div className="m-auto flex flex-col items-center gap-3 p-4 text-center">
          <p className="text-sm text-muted">{MESSAGES[state.error.code] ?? `No lyrics: ${state.error.message}`}</p>
          {state.error.code !== "not_found" && (
            <button type="button" onClick={retry} className="rounded-full border border-line px-4 py-1.5 text-sm hover:border-brass">
              Try again
            </button>
          )}
        </div>
      )}
      {state.status === "ready" && (
        <>
          <div className="flex shrink-0 items-center justify-between gap-3 pb-2">
            <p className="min-w-0 truncate text-xs text-muted">
              {/* With a language to pick, the picker names it. */}
              {describeLyrics(state.lyrics.languages.length > 1 ? { ...state.lyrics, source: null } : state.lyrics)}
              {!state.lyrics.synced && " · not timed"}
            </p>
            {state.lyrics.languages.length > 1 && (
              <SelectBox
                label="Subtitle language"
                value={state.lyrics.language ?? ""}
                options={state.lyrics.languages.map((l) => [l.code, l.name] as const)}
                onChange={(code) => setLanguage({ id: track.sourceId, code })}
              />
            )}
          </div>
          <Lines lyrics={state.lyrics} size={size} />
        </>
      )}
    </div>
  );
}

function Lines({ lyrics, size }: { lyrics: Lyrics; size: "normal" | "large" }) {
  const s = usePlayerState();
  const list = useRef<HTMLOListElement>(null);
  const userScrolledAt = useRef(0);
  const current = lyrics.synced ? currentLine(lyrics.lines, s.positionSec * 1000) : -1;
  const canSeek = lyrics.synced && (s.status === "playing" || s.status === "ready");

  // Keep the current line in the middle, unless the person is looking around.
  useEffect(() => {
    const el = list.current;
    if (!el || current < 0 || Date.now() - userScrolledAt.current < FOLLOW_PAUSE_MS) return;
    const line = el.children[current] as HTMLElement | undefined;
    if (!line) return;
    const top = line.offsetTop - el.offsetTop - el.clientHeight / 2 + line.clientHeight / 2;
    el.scrollTo?.({ top: Math.max(0, top), behavior: "smooth" });
  }, [current]);

  const text = size === "large" ? "text-xl leading-snug" : "text-base leading-snug";
  const noteScroll = () => (userScrolledAt.current = Date.now());

  return (
    <ol
      ref={list}
      aria-label={lyrics.kind === "lyrics" ? "Lyrics" : "Subtitles"}
      onWheel={noteScroll}
      onTouchMove={noteScroll}
      className={`min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pb-[40%] font-display ${text}`}
    >
      {lyrics.lines.map((line, i) => {
        const past = i < current;
        const now = i === current;
        const style = !lyrics.synced ? "text-text" : now ? "font-semibold text-text" : past ? "text-muted/70" : "text-muted";
        if (!line.text) return <li key={i} aria-hidden="true" className="h-2" />;
        return (
          <li key={i} aria-current={now ? "true" : undefined} className={`transition-colors ${style}`}>
            {canSeek && line.startMs !== null ? (
              <button
                type="button"
                className="text-left"
                onClick={() => {
                  userScrolledAt.current = 0;
                  void playerActions.seek(line.startMs! / 1000);
                }}
              >
                {line.text}
              </button>
            ) : (
              line.text
            )}
          </li>
        );
      })}
    </ol>
  );
}
