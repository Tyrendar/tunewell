import { useEffect, useState } from "react";
import { followStore, useFollowing } from "../artists/followStore";
import { channelApi } from "../artists/channelApi";
import { TrackArtwork } from "../components/ui/Artwork";
import { buttonRow } from "../components/ui/buttonRow";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, FollowIcon, FollowingIcon, PlayIcon, PlusIcon } from "../components/ui/icons";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { errorMessage } from "../lib/errors";
import { formatCount, formatRelative } from "../lib/format";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import type { ChannelPage, ChannelUpload } from "../sources/types";

/** A YouTube channel (podcasts, audiobooks, video essays, ...): its latest uploads, playable, and Follow. */
export function ChannelView({ channel }: ViewProps) {
  const player = usePlayerState();
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; page: ChannelPage | null; error: string | null }>({
    status: "loading", page: null, error: null,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [moreAbout, setMoreAbout] = useState(false);
  const id = channel?.channelId ?? "";

  const load = async () => {
    if (!id) return;
    setState({ status: "loading", page: null, error: null });
    try {
      setState({ status: "ready", page: await channelApi.get(id, false), error: null });
    } catch (e) {
      setState({ status: "error", page: null, error: errorMessage(e) });
    }
  };

  useEffect(() => {
    setSelected(null);
    setMoreAbout(false);
    void load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps -- reload only for another channel

  if (!channel) return null;

  if (state.status === "error") {
    return (
      <EmptyState
        icon={AlertIcon}
        title={`Couldn't open ${channel.name}`}
        action={
          <button type="button" onClick={() => void load()} className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink">
            Try again
          </button>
        }
      >
        {state.error}
      </EmptyState>
    );
  }

  const page = state.page;
  const uploads = page?.uploads ?? [];
  return (
    <div className="space-y-8 pb-8">
      <header className="flex flex-wrap items-end gap-6">
        {page ? (
          <TrackArtwork track={{ sourceId: page.id, artworkUrl: page.artworkUrl }} size="large" className="w-40 rounded-full shadow-2xl shadow-black/40" />
        ) : (
          <div className="h-40 w-40 animate-pulse rounded-full bg-raised" />
        )}
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-xs font-medium text-muted">Channel</p>
          <h1 className="mt-1 truncate font-display text-4xl font-semibold tracking-tight lg:text-5xl">{page?.name ?? channel.name}</h1>
          {page?.subscribers != null && <p className="mt-2 text-sm text-muted">{formatCount(page.subscribers)} subscribers</p>}
          {page?.description && (
            <>
              <p className={`mt-2 max-w-2xl whitespace-pre-line text-sm text-muted ${moreAbout ? "" : "line-clamp-2"}`}>{page.description}</p>
              {page.description.length > 160 && (
                <button type="button" onClick={() => setMoreAbout((v) => !v)} className="text-xs text-muted underline hover:text-text">
                  {moreAbout ? "Less" : "More"}
                </button>
              )}
            </>
          )}
          <div className={`mt-5 ${buttonRow} items-center gap-3`}>
            <button
              type="button"
              disabled={uploads.length === 0}
              onClick={() => queue.playAll(uploads, { shuffle: false })}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
            >
              <PlayIcon size={16} /> Play latest
            </button>
            <button
              type="button"
              disabled={uploads.length === 0}
              onClick={() => {
                queue.addAllToQueue(uploads);
                toast.show(`Added ${uploads.length} videos to the queue`);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
            >
              <PlusIcon size={16} /> Add all to queue
            </button>
            {page && <FollowChannelButton page={page} />}
          </div>
        </div>
      </header>

      <section aria-label="Latest uploads">
        <h2 className="mb-2 font-display text-xl font-medium">Latest uploads</h2>
        {!page && <TrackListSkeleton />}
        {page && uploads.length === 0 && <p className="text-sm text-muted">No playable uploads on this channel.</p>}
        {uploads.length > 0 && (
          <TrackList
            label={`${page?.name ?? channel.name}: latest uploads`}
            tracks={uploads}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => queue.playAll(uploads, { start: i })}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={false}
            extras={[{ header: "Published", render: (t) => published(t as ChannelUpload) }]}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
            ]}
          />
        )}
      </section>
    </div>
  );
}

const published = (u: ChannelUpload) => (u.publishedAt ? formatRelative(u.publishedAt) : "");

/** Follow / Following: a followed channel's new uploads show under New releases. */
function FollowChannelButton({ page }: { page: ChannelPage }) {
  const following = useFollowing().channels.some((c) => c.id === page.id);
  useEffect(() => {
    void followStore.load();
  }, []);
  return (
    <button
      type="button"
      aria-pressed={following}
      onClick={() => {
        if (following) {
          void followStore.unfollowChannel(page.id);
        } else {
          void followStore.followChannel(page);
          toast.show(`Following ${page.name}. New uploads show under New releases.`);
        }
      }}
      className={`inline-flex items-center gap-2 rounded-full border px-5 py-2.5 text-sm font-medium transition-colors
        ${following ? "border-brass text-brass" : "border-line hover:border-text"}`}
    >
      {following ? <FollowingIcon size={16} /> : <FollowIcon size={16} />}
      {following ? "Following" : "Follow"}
    </button>
  );
}
