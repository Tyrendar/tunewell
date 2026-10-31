import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../lib/errors";
import { soundFx } from "../../audio/soundFx";
import { createAudioClock, getVideo, syncVideo, type VideoStream } from "../../player/video";
import { player } from "../../player/usePlayer";
import type { SourceTrack } from "../../sources/types";

/** How often the video is checked against the audio (besides every player change). */
const CHECK_EVERY_MS = 250;

/**
 * The playing song's video, muted and in step with the audio. Mounted only while shown:
 * unmounting stops the video's stream (the audio is never touched).
 */
export function VideoView({ track, className = "" }: { track: SourceTrack; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<{ id: string; video: VideoStream | null; error: string | null }>({ id: "", video: null, error: null });
  const current = state.id === track.sourceId ? state : { id: track.sourceId, video: null, error: null };

  useEffect(() => {
    let cancelled = false;
    setState({ id: track.sourceId, video: null, error: null });
    getVideo(track).then(
      (video) => !cancelled && setState({ id: track.sourceId, video, error: null }),
      (e) => !cancelled && setState({ id: track.sourceId, video: null, error: errorMessage(e) }),
    );
    return () => {
      cancelled = true;
    };
  }, [track.sourceId]); // eslint-disable-line react-hooks/exhaustive-deps -- a new video only for another song

  const url = current.video?.url;
  useEffect(() => {
    const el = ref.current;
    if (!el || !url) return;
    const audioAt = createAudioClock();
    const sync = () => {
      if (el.readyState === 0) return; // no metadata yet: positions mean nothing
      const s = player.getState();
      if (s.track?.sourceId !== track.sourceId) return;
      const playing = s.status === "playing" && !s.buffering;
      const speed = soundFx.getState().speed;
      const action = syncVideo(
        { currentTime: el.currentTime, paused: el.paused, seeking: el.seeking, playbackRate: el.playbackRate },
        { positionSec: audioAt({ positionSec: s.positionSec, playing, speed }), playing, speed },
      );
      if (action.rate !== undefined) el.playbackRate = action.rate;
      if (action.seekTo !== undefined) el.currentTime = Math.min(action.seekTo, Number.isFinite(el.duration) ? el.duration : action.seekTo);
      if (action.play) void el.play().catch(() => {}); // muted video may always play; a failure just leaves the picture still
      if (action.pause) el.pause();
    };
    el.addEventListener("loadedmetadata", sync);
    const stop = player.subscribe(sync);
    const timer = setInterval(sync, CHECK_EVERY_MS);
    sync();
    return () => {
      el.removeEventListener("loadedmetadata", sync);
      stop();
      clearInterval(timer);
      // Stop streaming: the element's network request ends with its source.
      el.removeAttribute("src");
      el.load();
    };
  }, [url, track.sourceId]);

  return (
    <div className={`relative overflow-hidden bg-black ${className}`}>
      {url && (
        <video ref={ref} src={url} muted playsInline preload="auto" aria-label={`Video: ${track.title}`} className="h-full w-full object-contain" />
      )}
      {!url && !current.error && (
        <p className="absolute inset-0 flex items-center justify-center text-sm text-white/70">Loading video…</p>
      )}
      {current.error && (
        <p role="alert" className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white/80">
          No video: {current.error}
        </p>
      )}
    </div>
  );
}
