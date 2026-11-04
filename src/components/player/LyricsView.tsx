import { useEffect, useRef, useState } from "react";
import {
  currentLine,
  describeLyrics,
  languageName,
  sameLanguage,
  TRANSLATE_LANGUAGES,
  translateMode,
  useLyrics,
  useTranslateMode,
  useTranslation,
  type Lyrics,
  type TranslationState,
} from "../../player/lyrics";
import { platform } from "../../platform";
import { playerActions, usePlayerState } from "../../player/usePlayer";
import type { SourceTrack } from "../../sources/types";
import { SelectBox } from "../settings/controls";

/** Lines already sung, faded. Phones fade them less so they still read (4.5:1 contrast). */
const PAST = platform.isTouch ? "text-muted/85" : "text-muted/70";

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
  const translate = useTranslateMode();
  const lyrics = state.status === "ready" ? state.lyrics : null;
  // Subtitles already in the language asked for: nothing to translate (the words say so).
  const already = translate.on && !!lyrics && sameLanguage(lyrics.language, translate.target);
  const [translation, retryTranslation] = useTranslation(track, lyrics, translate.on && !already ? translate.target : null);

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
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 pb-2">
            <p className="min-w-0 flex-1 truncate text-xs text-muted">
              {/* With a language to pick, the picker names it. */}
              {describeLyrics(state.lyrics.languages.length > 1 ? { ...state.lyrics, source: null } : state.lyrics)}
              {!state.lyrics.synced && " · not timed"}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              {state.lyrics.languages.length > 1 && (
                <SelectBox
                  label="Subtitle language"
                  value={state.lyrics.language ?? ""}
                  options={state.lyrics.languages.map((l) => [l.code, l.name] as const)}
                  onChange={(code) => setLanguage({ id: track.sourceId, code })}
                />
              )}
              <button
                type="button"
                aria-pressed={translate.on}
                onClick={() => translateMode.set({ on: !translate.on })}
                className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                  translate.on ? "border-brass bg-brass/15 text-text" : "border-line text-muted hover:text-text"
                }`}
              >
                Translate
              </button>
              {translate.on && (
                <SelectBox
                  label="Translate into"
                  value={translate.target}
                  options={TRANSLATE_LANGUAGES.map(([code, name]) => [code, name] as const)}
                  onChange={(target) => translateMode.set({ target })}
                />
              )}
            </div>
          </div>
          {translate.on && (
            <TranslationNote state={translation} already={already} target={translate.target} retry={retryTranslation} />
          )}
          <Lines
            lyrics={state.lyrics}
            translated={!already && translation.status === "ready" && !sameLanguage(translation.translation.language, translate.target)
              ? translation.translation.lines
              : null}
            size={size}
          />
        </>
      )}
    </div>
  );
}

/** How the translation is going: a line above the lyrics while it loads, fails or isn't needed. */
function TranslationNote({ state, already, target, retry }: { state: TranslationState; already: boolean; target: string; retry: () => void }) {
  const into = languageName(target);
  let text: string | null = null;
  if (already || (state.status === "ready" && sameLanguage(state.translation.language, target))) text = `Already in ${into}.`;
  else if (state.status === "loading") text = `Translating into ${into}…`;
  else if (state.status === "error")
    text = state.error.code === "network" ? "Couldn't reach Google Translate." : `Couldn't translate: ${state.error.message}`;
  else if (state.status === "ready" && state.translation.language)
    text = `Translated from ${languageName(state.translation.language)} by Google`;
  if (!text) return null;
  return (
    <p role="status" className="flex shrink-0 items-center gap-2 pb-2 text-xs text-muted">
      {text}
      {state.status === "error" && (
        <button type="button" onClick={retry} className="underline hover:text-text">
          Try again
        </button>
      )}
    </p>
  );
}

function Lines({ lyrics, translated, size }: { lyrics: Lyrics; translated: string[] | null; size: "normal" | "large" }) {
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
  const under = size === "large" ? "text-base" : "text-sm";
  const noteScroll = () => (userScrolledAt.current = Date.now());

  return (
    <ol
      ref={list}
      aria-label={lyrics.kind === "lyrics" ? "Lyrics" : "Subtitles"}
      onWheel={noteScroll}
      onTouchMove={noteScroll}
      // Room after the last line so it can scroll to the middle. In the phone player as a spacer:
      // padding can't shrink, so on a short screen it kept lines showing past the list's end.
      className={`min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain font-display ${size === "large" ? "" : "pb-[40%]"} ${text}`}
    >
      {lyrics.lines.map((line, i) => {
        const past = i < current;
        const now = i === current;
        const style = !lyrics.synced ? "text-text" : now ? "font-semibold text-text" : past ? PAST : "text-muted";
        if (!line.text) return <li key={i} aria-hidden="true" className="h-2" />;
        // The translation goes under its line (in time with it), unless it says the same.
        const second = translated?.[i]?.trim();
        const words = (
          <>
            <span className="block">{line.text}</span>
            {second && second !== line.text.trim() && (
              <span className={`mt-0.5 block font-sans font-normal italic opacity-75 ${under}`}>
                {second}
              </span>
            )}
          </>
        );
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
                {words}
              </button>
            ) : (
              words
            )}
          </li>
        );
      })}
      {/* The phone player is a size container: 40% of its height, as the padding was of the width. */}
      {size === "large" && <li aria-hidden="true" className="h-[40cqh]" />}
    </ol>
  );
}
