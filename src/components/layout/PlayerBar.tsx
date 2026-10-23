import { useState, type ReactNode } from "react";
import { formatDuration } from "../../lib/format";
import type { PlayerError } from "../../player/types";
import { playerActions, skipBy, SKIP_SEC, usePlayerState } from "../../player/usePlayer";
import { upcoming } from "../../queue/queue";
import { queue, useQueueState } from "../../queue/useQueue";
import { TrackArtwork, hueFromString } from "../ui/Artwork";
import { FavoriteButton } from "../ui/FavoriteButton";
import { ArtistLinks } from "../artists/ArtistLinks";
import { songInfo } from "../../tracks/songInfo";
import {
  Back10Icon,
  Forward10Icon,
  MuteIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  RetryIcon,
  CloseIcon,
  ExpandIcon,
  LyricsIcon,
  ShuffleIcon,
  VideoIcon,
  VolumeIcon,
} from "../ui/icons";
import { videoMode, useVideoMode } from "../../player/video";
import { VideoView } from "../player/VideoView";
import { lyricsMode, useLyricsMode } from "../../player/lyrics";
import { LyricsView } from "../player/LyricsView";
import { Slider } from "../ui/Slider";
import { plainMessage } from "../../lib/errors";
import { platform } from "../../platform";

interface PlayerBarProps {
  queueOpen: boolean;
  onToggleQueue: () => void;
}

/**
 * Persistent bottom player. Rendered once by the shell, outside the view
 * area, so it keeps playing while the user navigates.
 */
export function PlayerBar({ queueOpen, onToggleQueue }: PlayerBarProps) {
  const s = usePlayerState();
  const q = useQueueState();
  const hasNext = upcoming(q).length > 0 || (q.repeat !== "off" && q.items.length > 0);
  const repeatLabel = { off: "Repeat: off", queue: "Repeat: queue", track: "Repeat: this song" }[q.repeat];
  /** Position under the seek bar while it's being dragged. */
  const [preview, setPreview] = useState<number | null>(null);
  const playing = s.status === "playing";
  const loading = s.status === "loading";
  const failed = s.status === "error";
  const waiting = loading || (playing && s.buffering);
  const canSeek = s.status === "ready" || playing;
  const shownPosition = preview ?? s.positionSec;
  const hue = s.track ? hueFromString(s.track.sourceId) : 0;
  const videoOn = useVideoMode();
  const lyricsOn = useLyricsMode();

  return (
    <footer
      aria-label="Player"
      className="grid h-22 grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-4 border-t border-line
        bg-panel px-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)]"
    >
      {/* Now playing */}
      <div className="flex min-w-0 items-center gap-3">
        {s.track ? (
          <>
            <div className="relative shrink-0">
              {/* Ambient glow picks up the track's color: the bar's one flourish. */}
              <div
                aria-hidden="true"
                className="absolute -inset-2 rounded-xl blur-xl transition-opacity duration-700"
                style={{ background: `hsl(${hue} 70% 55%)`, opacity: playing ? 0.45 : 0.15 }}
              />
              <button
                type="button"
                onClick={() => s.track && songInfo.open(s.track)}
                aria-label="Song info"
                title="Song info"
                className="relative block rounded-md"
              >
                <TrackArtwork track={s.track} size="small" className="w-14 rounded-md" />
              </button>
            </div>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-1">
                <p className="truncate text-sm font-medium">{s.track.title}</p>
                <FavoriteButton track={s.track} size={15} className="shrink-0" />
              </div>
              {s.status === "error" && s.error ? (
                <p className="flex min-w-0 items-center gap-2 text-xs text-danger" role="alert">
                  <span className="truncate" title={s.error.message}>{describeError(s.error)}</span>
                  <button type="button" onClick={() => void playerActions.retry()} className="shrink-0 underline hover:text-text">
                    Retry
                  </button>
                </p>
              ) : (
                <p className="truncate text-xs text-muted">
                  {loading ? "Getting audio…" : waiting ? "Buffering…" : <ArtistLinks track={s.track} />}
                </p>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="aspect-square w-14 shrink-0 rounded-md border border-dashed border-line" />
            <p className="text-sm text-muted">Nothing playing</p>
          </>
        )}
      </div>

      {/* Transport + progress */}
      <div className="flex flex-col items-center gap-1">
        <div className="flex items-center gap-2">
          <IconButton
            label={q.shuffle ? "Shuffle: on" : "Shuffle: off"}
            tooltip="Shuffle"
            pressed={q.shuffle}
            onClick={queue.toggleShuffle}
            className="hidden md:inline-flex"
          >
            <ShuffleIcon size={18} />
          </IconButton>
          <IconButton label="Previous" disabled={!s.track} onClick={queue.previous}>
            <PrevIcon size={18} />
          </IconButton>
          <IconButton label={`Back ${SKIP_SEC} seconds`} disabled={!canSeek} onClick={() => skipBy(-SKIP_SEC)}>
            <Back10Icon size={20} />
          </IconButton>
          <button
            type="button"
            onClick={() => void playerActions.togglePlay()}
            disabled={!s.track || loading}
            aria-label={loading ? "Loading" : failed ? "Retry" : playing ? "Pause" : "Play"}
            title={failed ? "Retry" : undefined}
            className="relative mx-1 inline-flex h-10 w-10 items-center justify-center rounded-full bg-text text-ink
              transition-transform hover:scale-105 active:scale-95 disabled:hover:scale-100
              [&:disabled:not([aria-label=Loading])]:opacity-40"
          >
            {loading ? (
              <span className="spinner" />
            ) : failed ? (
              <RetryIcon size={18} />
            ) : playing ? (
              <PauseIcon size={18} />
            ) : (
              <PlayIcon size={18} />
            )}
            {playing && s.buffering && (
              // Still playing, waiting for data: ring around the pause icon.
              <span aria-hidden="true" className="spinner-ring text-brass" />
            )}
          </button>
          <IconButton label={`Forward ${SKIP_SEC} seconds`} disabled={!canSeek} onClick={() => skipBy(SKIP_SEC)}>
            <Forward10Icon size={20} />
          </IconButton>
          <IconButton label="Next" disabled={!hasNext} onClick={queue.next}>
            <NextIcon size={18} />
          </IconButton>
          <IconButton
            label={repeatLabel}
            tooltip="Repeat"
            pressed={q.repeat !== "off"}
            onClick={queue.cycleRepeat}
            className="relative hidden md:inline-flex"
          >
            <RepeatIcon size={18} />
            {q.repeat === "track" && (
              <span className="absolute right-0.5 top-0.5 text-[9px] font-bold leading-none">1</span>
            )}
          </IconButton>
        </div>

        <div className="flex w-full items-center gap-2">
          <span className={`w-10 text-right text-xs tabular-nums ${preview !== null ? "text-text" : "text-muted"}`}>
            {formatDuration(shownPosition)}
          </span>
          <Slider
            className="flex-1"
            label="Seek"
            value={Math.min(s.positionSec, s.durationSec)}
            max={s.durationSec}
            step={0.5}
            disabled={!canSeek}
            valueText={`${formatDuration(shownPosition)} of ${formatDuration(s.durationSec)}`}
            commitOnRelease
            onPreview={setPreview}
            buffered={s.bufferedSec}
            onChange={(v) => void playerActions.seek(v)}
          />
          <span className="w-10 text-xs tabular-nums text-muted">{formatDuration(s.durationSec)}</span>
        </div>
      </div>

      {/* Volume + queue */}
      <div className="flex items-center justify-end gap-2">
        <IconButton
          label={lyricsOn ? "Hide lyrics" : "Show lyrics"}
          tooltip="Lyrics"
          pressed={lyricsOn}
          disabled={!s.track}
          onClick={lyricsMode.toggle}
        >
          <LyricsIcon size={18} />
        </IconButton>
        <IconButton
          label={videoOn ? "Back to audio only" : "Show video"}
          tooltip="Video"
          pressed={videoOn}
          disabled={!s.track}
          onClick={videoMode.toggle}
        >
          <VideoIcon size={18} />
        </IconButton>
        <IconButton
          label={queueOpen ? "Hide queue" : "Show queue"}
          tooltip="Queue"
          pressed={queueOpen}
          onClick={onToggleQueue}
          className="hidden md:inline-flex"
        >
          <QueueIcon size={18} />
        </IconButton>
        <IconButton label={s.muted ? "Unmute" : "Mute"} onClick={() => void playerActions.toggleMute()}>
          {s.muted || s.volume === 0 ? <MuteIcon size={18} /> : <VolumeIcon size={18} />}
        </IconButton>
        <Slider
          className="hidden w-28 md:block"
          label="Volume"
          value={s.muted ? 0 : Math.round(s.volume * 100)}
          max={100}
          valueText={`${Math.round(s.volume * 100)}%`}
          onChange={(v) => void playerActions.setVolume(v / 100)}
        />
      </div>
      {(videoOn || lyricsOn) && s.track && <MediaPanel track={s.track} video={videoOn} lyrics={lyricsOn} />}
    </footer>
  );
}

/** The video and/or the lyrics, floating above the player bar's right end; two sizes. */
function MediaPanel({ track, video, lyrics }: { track: NonNullable<ReturnType<typeof usePlayerState>["track"]>; video: boolean; lyrics: boolean }) {
  const [large, setLarge] = useState(false);
  return (
    <div
      role="region"
      aria-label={video ? "Video" : "Lyrics"}
      className={`fixed bottom-24 right-4 z-30 flex max-h-[calc(100vh-8rem)] flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl shadow-black/50
        ${large ? "w-[min(56rem,calc(100vw-2rem))]" : "w-[min(26rem,calc(100vw-2rem))]"}`}
    >
      {video && (
        <div className="relative shrink-0">
          <VideoView track={track} className="aspect-video w-full" />
          <PanelButtons video large={large} onLarge={() => setLarge((v) => !v)} />
        </div>
      )}
      {lyrics && (
        <div className={`relative flex min-h-0 flex-col px-4 pt-3 ${video ? "h-56" : large ? "h-[min(36rem,calc(100vh-8rem))]" : "h-[min(26rem,calc(100vh-8rem))]"}`}>
          <LyricsView track={track} className="h-full pr-14" />
          {!video && <PanelButtons video={false} large={large} onLarge={() => setLarge((v) => !v)} />}
        </div>
      )}
    </div>
  );
}

function PanelButtons({ video, large, onLarge }: { video: boolean; large: boolean; onLarge: () => void }) {
  const what = video ? "video" : "lyrics";
  return (
    <div className="absolute right-2 top-2 flex gap-1">
      <button
        type="button"
        aria-label={large ? `Smaller ${what}` : `Larger ${what}`}
        title={large ? "Smaller" : "Larger"}
        onClick={onLarge}
        className="rounded-full bg-black/60 p-1.5 text-white/80 hover:text-white"
      >
        <ExpandIcon size={16} />
      </button>
      <button
        type="button"
        aria-label={video ? "Back to audio only" : "Hide lyrics"}
        title={video ? "Audio only" : "Hide lyrics"}
        onClick={() => (video ? videoMode.set(false) : lyricsMode.set(false))}
        className="rounded-full bg-black/60 p-1.5 text-white/80 hover:text-white"
      >
        <CloseIcon size={16} />
      </button>
    </div>
  );
}

interface IconButtonProps {
  label: string;
  /** Tooltip, if different from the label. Toggles use a fixed one: native tooltips go stale. */
  tooltip?: string;
  /** Toggle buttons (shuffle, repeat, queue): brass when on. */
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
  onClick?: () => void;
  children: ReactNode;
}

function IconButton({ label, tooltip, pressed, disabled, className = "inline-flex", onClick, children }: IconButtonProps) {
  const color = pressed ? "text-brass" : "text-muted hover:text-text";
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={tooltip ?? label}
      disabled={disabled}
      onClick={onClick}
      className={`h-8 w-8 items-center justify-center rounded-full transition-colors
        disabled:opacity-35 ${color} ${className}`}
    >
      {children}
    </button>
  );
}

/** Short, plain-language error for the bar; the full detail is in the tooltip. */
export function describeError(error: PlayerError): string {
  switch (error.code) {
    case "blocked":
      return "Blocked by the music service.";
    case "not_found":
      return "This song isn't available.";
    case "network":
      return "Can't reach the music service.";
    case "timeout":
      return "The audio stopped arriving.";
    case "unavailable":
      return platform.isAndroid
        ? "The music service didn't start. Restart Tunewell."
        : "Playback isn't set up. Run npm run setup:python.";
    default: {
      if (!platform.isTouch) return error.message;
      const plain = plainMessage(error.message, error.code);
      return plain.charAt(0).toUpperCase() + plain.slice(1);
    }
  }
}
