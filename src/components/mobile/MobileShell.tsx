import { useState, type ReactNode, type RefObject } from "react";
import { FOOTER_NAV, LIBRARY_NAV, PRIMARY_NAV, useNavigate, type NavItem, type ViewId } from "../../navigation";
import { describeSound, useSoundFx } from "../../audio/soundFx";
import { offlineKey, useOffline } from "../../cache/offline";
import { songActions } from "../tracks/songActions";
import { TrackMenu } from "../ui/TrackMenu";
import { formatDuration } from "../../lib/format";
import { playerActions, skipBy, SKIP_SEC, usePlayerState } from "../../player/usePlayer";
import { current, upcoming } from "../../queue/queue";
import { queue, useQueueState } from "../../queue/useQueue";
import { useBackToClose } from "../../platform/backHistory";
import { useNewReleaseCount } from "../../artists/followStore";
import { ArtistLinks } from "../artists/ArtistLinks";
import { describeError } from "../layout/PlayerBar";
import { QueuePanel } from "../queue/QueuePanel";
import { TrackArtwork } from "../ui/Artwork";
import { FavoriteButton } from "../ui/FavoriteButton";
import {
  Back10Icon,
  ChevronDownIcon,
  EqualizerIcon,
  FollowIcon,
  PodcastIcon,
  Forward10Icon,
  LyricsIcon,
  MoreIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  RetryIcon,
  ShuffleIcon,
  VideoIcon,
  WaveIcon,
} from "../ui/icons";
import { videoMode, useVideoMode } from "../../player/video";
import { VideoView } from "../player/VideoView";
import { lyricsMode, useLyricsMode } from "../../player/lyrics";
import { LyricsView } from "../player/LyricsView";
import { dontSuggest } from "../player/dontSuggest";
import { ShuffleModeSheet } from "../player/ShuffleModeSheet";
import { MODE_INFO } from "../../queue/shuffle/settings";
import { Slider } from "../ui/Slider";
import { ChapterLine, SpeedButton } from "../podcasts/PlayerExtras";
import { platform } from "../../platform";

const byId = (id: ViewId) => [...PRIMARY_NAV, ...LIBRARY_NAV, ...FOOTER_NAV].find((n) => n.id === id)!;
/** Bottom tabs; everything else is under "More". */
const TABS: NavItem[] = [byId("home"), byId("search"), byId("library"), byId("playlists")];
const MORE: NavItem[] = [
  // Favorites isn't here: it's the first card on Playlists.
  byId("new"),
  ...(__EQUALIZER__ ? [{ id: "shows", label: "Shows", icon: PodcastIcon } as const] : []),
  byId("history"),
  ...(__EQUALIZER__ ? [{ id: "taste", label: "Your taste", icon: FollowIcon } as const] : []),
  ...(__EQUALIZER__ ? [{ id: "equalizer", label: "Equalizer", icon: EqualizerIcon } as const] : []),
  ...(__EQUALIZER__ ? [{ id: "effects", label: "Sound effects", icon: WaveIcon } as const] : []),
  byId("settings"),
];

interface MobileShellProps {
  /** The page shown (sub-pages are mapped to their section by the caller). */
  active: ViewId;
  onNavigate: (view: ViewId) => void;
  mainRef: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * Phone layout: the page, a mini player and bottom tabs. The mini player opens the
 * full-screen player; Android's back button closes whatever is open on top.
 */
export function MobileShell({ active, onNavigate, mainRef, children }: MobileShellProps) {
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  useBackToClose(nowPlayingOpen, () => setNowPlayingOpen(false));
  useBackToClose(queueOpen, () => setQueueOpen(false));
  useBackToClose(moreOpen, () => setMoreOpen(false));

  const moreActive = MORE.some((m) => m.id === active);
  const newReleases = useNewReleaseCount();

  return (
    <div className="flex h-full flex-col">
      {/* Pages never scroll sideways on a phone (carousels scroll inside themselves). */}
      <main
        ref={mainRef}
        // Scrolling the page puts the keyboard away (as in other apps): what's under the finger
        // then stops moving as the keyboard closes, and the results are all in view.
        onTouchMove={(e) => {
          const active = document.activeElement;
          if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && e.target !== active) active.blur();
        }}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-6 pt-5"
      >
        {children}
      </main>
      <MiniPlayer onOpen={() => setNowPlayingOpen(true)} />
      <nav aria-label="Main" className="grid grid-cols-5 border-t border-line bg-panel">
        {TABS.map((item) => (
          <TabButton key={item.id} item={item} active={item.id === active} onClick={() => onNavigate(item.id)} />
        ))}
        <TabButton
          item={{ id: "settings", label: "More", icon: MoreIcon }}
          active={moreActive || moreOpen}
          dot={newReleases > 0}
          onClick={() => setMoreOpen(true)}
        />
      </nav>

      {moreOpen && (
        <Sheet label="More" onClose={() => setMoreOpen(false)}>
          <ul className="py-2">
            {MORE.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate(item.id);
                      setMoreOpen(false);
                    }}
                    className={`flex w-full items-center gap-4 px-6 py-3.5 text-left text-base ${item.id === active ? "text-brass" : ""}`}
                  >
                    <Icon size={22} />
                    {item.label}
                    {item.id === "new" && newReleases > 0 && <NewBadge count={newReleases} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </Sheet>
      )}

      {nowPlayingOpen && <NowPlaying onClose={() => setNowPlayingOpen(false)} onOpenQueue={() => setQueueOpen(true)} />}

      {queueOpen && (
        <div className="fixed inset-0 z-50 flex bg-panel [&>aside]:w-full [&>aside]:border-l-0">
          <QueuePanel onClose={() => setQueueOpen(false)} />
        </div>
      )}
    </div>
  );
}

function TabButton({ item, active, dot, onClick }: { item: NavItem; active: boolean; dot?: boolean; onClick: () => void }) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex flex-col items-center gap-1 pb-2 pt-2.5 text-[11px] font-medium ${active ? "text-text" : "text-muted"}`}
    >
      <span className={`relative ${active ? "text-brass" : ""}`}>
        <Icon size={22} />
        {dot && <span aria-label="New music" className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-brass" />}
      </span>
      {item.label}
    </button>
  );
}

/** How many new releases from followed artists haven't been seen. */
function NewBadge({ count }: { count: number }) {
  return (
    <span aria-label={`${count} new`} className="ml-auto rounded-full bg-brass px-2 py-0.5 text-xs font-semibold text-brass-ink">
      {count}
    </span>
  );
}

/** Bottom sheet over a dimmed page; tapping outside closes it. */
function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/50" onClick={onClose}>
      <div role="dialog" aria-label={label} className="rounded-t-2xl bg-panel pb-2" onClick={(e) => e.stopPropagation()}>
        <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
        {children}
      </div>
    </div>
  );
}

/** Compact player above the tabs: tap to open the full player. */
function MiniPlayer({ onOpen }: { onOpen: () => void }) {
  const s = usePlayerState();
  const q = useQueueState();
  if (!s.track) return null;
  const loading = s.status === "loading";
  const hasNext = upcoming(q).length > 0 || (q.repeat !== "off" && q.items.length > 0);
  const progress = s.durationSec > 0 ? Math.min(100, (s.positionSec / s.durationSec) * 100) : 0;

  return (
    <div aria-label="Player" role="region" className="relative border-t border-line bg-panel">
      <div aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-line">
        <div className="h-full bg-brass" style={{ width: `${progress}%` }} />
      </div>
      <div className="flex items-center gap-3 px-3 py-2">
        <button type="button" onClick={onOpen} aria-label="Open player" className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <TrackArtwork track={s.track} size="small" className="w-11 shrink-0 rounded-md" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{s.track.title}</span>
            <span className={`block truncate text-xs ${s.status === "error" ? "text-danger" : "text-muted"}`}>
              {s.status === "error" && s.error ? describeError(s.error) : loading ? "Getting audio…" : (s.track.artist ?? "")}
            </span>
          </span>
        </button>
        <PlayButton size="small" />
        <button
          type="button"
          aria-label="Next"
          disabled={!hasNext}
          onClick={queue.next}
          className="inline-flex h-11 w-11 items-center justify-center text-text disabled:opacity-35"
        >
          <NextIcon size={22} />
        </button>
      </div>
    </div>
  );
}

/** Play/pause (retry after an error, spinner while loading). */
function PlayButton({ size }: { size: "small" | "large" }) {
  const s = usePlayerState();
  const playing = s.status === "playing";
  const loading = s.status === "loading";
  const failed = s.status === "error";
  const icon = size === "large" ? 30 : 22;
  return (
    <button
      type="button"
      onClick={() => void playerActions.togglePlay()}
      disabled={!s.track || loading}
      aria-label={loading ? "Loading" : failed ? "Retry" : playing ? "Pause" : "Play"}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full
        ${size === "large" ? "h-18 w-18 bg-text text-ink" : "h-11 w-11 text-text"}
        [&:disabled:not([aria-label=Loading])]:opacity-40`}
    >
      {loading ? (
        <span className="spinner" />
      ) : failed ? (
        <RetryIcon size={icon} />
      ) : playing ? (
        <PauseIcon size={icon} />
      ) : (
        <PlayIcon size={icon} />
      )}
      {playing && s.buffering && <span aria-hidden="true" className="spinner-ring text-brass" />}
    </button>
  );
}

/** Full-screen player: artwork, seek bar and all controls. */
function NowPlaying({ onClose, onOpenQueue }: { onClose: () => void; onOpenQueue: () => void }) {
  const s = usePlayerState();
  const q = useQueueState();
  const [preview, setPreview] = useState<number | null>(null);
  const hasNext = upcoming(q).length > 0 || (q.repeat !== "off" && q.items.length > 0);
  const canSeek = s.status === "ready" || s.status === "playing";
  const shown = preview ?? s.positionSec;
  const repeatLabel = { off: "Repeat: off", queue: "Repeat: queue", track: "Repeat: this song" }[q.repeat];
  const videoOn = useVideoMode();
  const lyricsOn = useLyricsMode();
  const navigate = useNavigate();
  const offlineState = useOffline();
  // What the sound effects are doing ("Slowed + reverb"), or null when off.
  const sound = describeSound(useSoundFx());
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [modePicker, setModePicker] = useState(false);
  const shuffleName = q.shuffle && q.shuffleState ? MODE_INFO[q.shuffleState.mode].name : null;
  // A song Discovery mixed in: marked, and it can be turned down.
  const playingItem = current(q);
  const suggested = playingItem?.suggested ? playingItem : null;

  return (
    <div role="dialog" aria-label="Now playing" className="fixed inset-0 z-40 flex flex-col bg-ink px-6 pb-8 pt-3">
      <div className="flex items-center justify-between">
        <button type="button" aria-label="Close player" onClick={onClose} className="-ml-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center text-muted">
          <ChevronDownIcon size={26} />
        </button>
        <p className="text-xs font-medium uppercase tracking-wider text-muted">Now playing</p>
        <button type="button" aria-label="Show queue" onClick={onOpenQueue} className="-mr-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center text-muted">
          <QueueIcon size={22} />
        </button>
      </div>

      {/* Sized to the space between the top bar and the title (a size container: the artwork and video
          fit its height, cqh). Narrow or short screens (Galaxy S24/S25: 384x832) clip, never spill over the
          title; it reaches the screen's sides, and shadows are small enough for its padding, so none is cut off. */}
      <div className={`flex min-h-0 flex-1 flex-col items-center -mx-6 gap-4 overflow-hidden px-6 py-6 [container-type:size] ${lyricsOn && s.track ? "" : "justify-center"}`}>
        {s.track && videoOn && (
          <VideoView
            track={s.track}
            className={`aspect-video w-full shrink-0 rounded-xl shadow-lg shadow-black/40 ${lyricsOn ? "max-h-[40cqh]" : "max-h-[calc(100cqh-3.5rem)]"}`}
          />
        )}
        {s.track && lyricsOn ? (
          <LyricsView track={s.track} size="large" className="w-full flex-1 overflow-hidden" />
        ) : s.track && videoOn ? null : s.track ? (
          <TrackArtwork track={s.track} size="large" className="aspect-square w-[min(100%,calc(100cqh-3.5rem))] max-w-sm shrink-0 rounded-xl shadow-lg shadow-black/40" />
        ) : (
          <div className="aspect-square w-[min(100%,calc(100cqh-3.5rem))] max-w-sm shrink-0 rounded-xl border border-dashed border-line" />
        )}
        {s.track && (
          // One row on every phone (short labels; each lit while on): a second row pushed the title down.
          <div className="flex shrink-0 justify-center gap-2">
            <button
              type="button"
              aria-pressed={videoOn}
              onClick={videoMode.toggle}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium
                ${videoOn ? "bg-brass text-brass-ink" : "bg-raised text-text"}`}
            >
              <VideoIcon size={18} /> Video
            </button>
            <button
              type="button"
              aria-pressed={lyricsOn}
              onClick={lyricsMode.toggle}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium
                ${lyricsOn ? "bg-brass text-brass-ink" : "bg-raised text-text"}`}
            >
              <LyricsIcon size={18} /> Lyrics
            </button>
            {__EQUALIZER__ && (
              <button
                type="button"
                aria-label={sound ? `Sound effects: ${sound}` : "Sound effects"}
                onClick={() => {
                  onClose();
                  navigate("effects");
                }}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium
                  ${sound ? "bg-brass text-brass-ink" : "bg-raised text-text"}`}
              >
                <WaveIcon size={18} /> Effects
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-2xl font-semibold">{s.track?.title ?? "Nothing playing"}</p>
          {s.track && (
            <p className="truncate text-base text-muted">
              <ArtistLinks track={s.track} onOpen={onClose} />
            </p>
          )}
          {s.track && platform.isAndroid && <ChapterLine track={s.track} positionSec={shown} onSeek={(sec) => void playerActions.seek(sec)} />}
          {suggested && (
            <p className="mt-1.5">
              <span className="rounded-full bg-raised px-2.5 py-0.5 text-xs font-medium text-brass">Suggested for you</span>
            </p>
          )}
        </div>
        {s.track && platform.isAndroid && <SpeedButton track={s.track} durationSec={s.durationSec} />}
        {s.track && <FavoriteButton track={s.track} size={24} className="-mt-1 shrink-0" />}
        {s.track && (
          <button
            type="button"
            aria-label={`More options for ${s.track.title}`}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setMenuAt({ x: box.right - 200, y: box.top - 8 });
            }}
            className="-mr-2.5 -mt-1 inline-flex h-11 w-11 shrink-0 items-center justify-center text-muted"
          >
            <MoreIcon size={24} />
          </button>
        )}
      </div>
      {s.track && menuAt && (
        <TrackMenu
          at={menuAt}
          label={`Options for ${s.track.title}`}
          title={s.track.title}
          subtitle={s.track.artist}
          onClose={() => setMenuAt(null)}
          // The same as a song's ⋯ in a list; Go to an artist leaves the player for their page.
          actions={[
            ...(suggested ? [{ label: "Don't suggest this", onSelect: () => void dontSuggest(suggested) }] : []),
            ...songActions(s.track, {
              navigate: (view, target) => {
                onClose();
                navigate(view, target);
              },
              downloaded: offlineState.downloaded.has(offlineKey(s.track)),
            }),
          ]}
        />
      )}

      {s.status === "error" && s.error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {describeError(s.error)}
        </p>
      )}

      <div className="mt-5">
        <Slider
          className="w-full"
          label="Seek"
          value={Math.min(s.positionSec, s.durationSec)}
          max={s.durationSec}
          step={0.5}
          disabled={!canSeek}
          valueText={`${formatDuration(shown)} of ${formatDuration(s.durationSec)}`}
          commitOnRelease
          onPreview={setPreview}
          buffered={s.bufferedSec}
          onChange={(v) => void playerActions.seek(v)}
        />
        <div className="mt-1 flex justify-between text-xs tabular-nums text-muted">
          <span>{formatDuration(shown)}</span>
          <span>{formatDuration(s.durationSec)}</span>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between">
        <button
          type="button"
          aria-label={q.shuffle ? `Shuffle: on${shuffleName ? ` (${shuffleName})` : ""}` : "Shuffle: off"}
          aria-pressed={q.shuffle}
          onClick={queue.toggleShuffle}
          // A long press picks how shuffle orders songs.
          onContextMenu={(e) => {
            e.preventDefault();
            setModePicker(true);
          }}
          className={`inline-flex h-11 w-11 shrink-0 items-center justify-center ${q.shuffle ? "text-brass" : "text-muted"}`}
        >
          <ShuffleIcon size={22} />
        </button>
        <button type="button" aria-label="Previous" disabled={!s.track} onClick={queue.previous} className="inline-flex h-11 w-11 shrink-0 items-center justify-center disabled:opacity-35">
          <PrevIcon size={28} />
        </button>
        <button type="button" aria-label={`Back ${SKIP_SEC} seconds`} disabled={!canSeek} onClick={() => skipBy(-SKIP_SEC)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center disabled:opacity-35">
          <Back10Icon size={28} />
        </button>
        <PlayButton size="large" />
        <button type="button" aria-label={`Forward ${SKIP_SEC} seconds`} disabled={!canSeek} onClick={() => skipBy(SKIP_SEC)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center disabled:opacity-35">
          <Forward10Icon size={28} />
        </button>
        <button type="button" aria-label="Next" disabled={!hasNext} onClick={queue.next} className="inline-flex h-11 w-11 shrink-0 items-center justify-center disabled:opacity-35">
          <NextIcon size={28} />
        </button>
        <button
          type="button"
          aria-label={repeatLabel}
          aria-pressed={q.repeat !== "off"}
          onClick={queue.cycleRepeat}
          className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center ${q.repeat !== "off" ? "text-brass" : "text-muted"}`}
        >
          <RepeatIcon size={22} />
          {q.repeat === "track" && <span className="absolute right-0.5 top-1 text-[11px] font-bold leading-none">1</span>}
        </button>
      </div>
      {/* Which shuffle is on; tapping it picks another. */}
      {shuffleName && (
        <button type="button" onClick={() => setModePicker(true)} className="mx-auto -mb-3 mt-1 min-h-11 px-4 text-sm text-muted">
          {shuffleName} shuffle
        </button>
      )}
      {modePicker && <ShuffleModeSheet onClose={() => setModePicker(false)} />}
    </div>
  );
}
