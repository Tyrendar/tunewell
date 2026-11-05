import { isEpisode } from "../podcasts/episodes";
import { current, peekNext, type QueueState } from "../queue/queue";
import { artistsOf } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";
import type { PlayerState } from "../player/types";
import type { AudioOptions } from "./audioOptions";

/** The next song is told to the player this long before the fade (or the end) starts. */
export const LEAD_SEC = 20;

/** Two songs of the same album (and artist): played gapless, never crossfaded. */
export function sameAlbum(a: SourceTrack, b: SourceTrack): boolean {
  if (!a.album || !b.album) return false;
  return a.album.trim().toLowerCase() === b.album.trim().toLowerCase() && artistsOf(a.artist)[0] === artistsOf(b.artist)[0];
}

/** How the move from `a` to `b` goes: null (as before: the next one loads at the end), or gapless / a fade of so many ms. */
export function transitionFor(a: SourceTrack, b: SourceTrack, aDurationSec: number, o: AudioOptions): { fadeMs: number } | null {
  if (isEpisode(a, aDurationSec) || isEpisode(b)) return null; // podcasts and long listening: one at a time
  if (a.source === b.source && a.sourceId === b.sourceId) return null;
  const fade = sameAlbum(a, b) ? 0 : o.crossfadeSec;
  if (fade > 0) return { fadeMs: fade * 1000 };
  return o.gapless ? { fadeMs: 0 } : null;
}

export interface TransitionTargets {
  player: { getState(): PlayerState; subscribe(listener: () => void): () => void };
  queue: { getState(): QueueState; subscribe(listener: () => void): () => void };
  element: {
    prepareNext(next: { key: string; url: string; fadeMs: number; title: string; artist: string | null; album: string | null; artworkUrl: string | null }): void;
    cancelNext(): void;
    readonly preparedNext: string | null;
  };
  /** The next song's playable URL (it starts fetching). */
  resolve(track: SourceTrack): Promise<{ url: string }>;
  options(): AudioOptions;
}

/**
 * Gapless playback and crossfade (Android): near the end of a song, the next one in the queue
 * is told to the player, which moves on to it without a gap or fading into it. If the queue's
 * next song changes meanwhile (Play next, a reorder), the player is told it's off.
 */
export function connectTransitions(t: TransitionTargets): () => void {
  /** What was told: for which play of which song, the next one's key. */
  let told: { playId: number; key: string } | null = null;
  let asking = false;

  const check = () => {
    const p = t.player.getState();
    const q = t.queue.getState();
    const now = current(q);
    const next = peekNext(q);
    const nextKey = next ? `${next.track.source}:${next.track.sourceId}` : null;

    // Told about a song that's no longer next (or the song changed): call it off.
    if (told && (told.playId !== p.playId || told.key !== nextKey)) {
      if (t.element.preparedNext) t.element.cancelNext();
      told = null;
    }
    if (told || asking || !p.track || !now || !next || p.status !== "playing") return;
    if (now.track.sourceId !== p.track.sourceId || !(p.durationSec > 0)) return;
    const how = transitionFor(p.track, next.track, p.durationSec, t.options());
    if (!how) return;
    const left = p.durationSec - p.positionSec;
    if (left > how.fadeMs / 1000 + LEAD_SEC) return;

    asking = true;
    const playId = p.playId;
    const key = nextKey!;
    void t.resolve(next.track).then(
      ({ url }) => {
        asking = false;
        const s = t.player.getState();
        const stillNext = peekNext(t.queue.getState());
        if (s.playId !== playId || !stillNext || `${stillNext.track.source}:${stillNext.track.sourceId}` !== key) return;
        told = { playId, key };
        const tr = next.track;
        t.element.prepareNext({ key, url, fadeMs: how.fadeMs, title: tr.title, artist: tr.artist, album: tr.album, artworkUrl: tr.artworkUrl });
      },
      () => {
        asking = false; // it loads as usual at the end
      },
    );
  };

  const stopPlayer = t.player.subscribe(check);
  const stopQueue = t.queue.subscribe(check);
  return () => {
    stopPlayer();
    stopQueue();
  };
}
