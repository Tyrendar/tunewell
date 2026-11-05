import { useEffect, useRef, useState } from "react";
import { episodes, useEpisodes } from "../podcasts/episodes";
import { platform } from "../platform";
import { recentlyPlayed } from "../home/recentlyPlayed";
import { followStore, useFollowing } from "../artists/followStore";
import { channelApi } from "../artists/channelApi";
import { TrackArtwork } from "../components/ui/Artwork";
import { buttonRow } from "../components/ui/buttonRow";
import { EmptyState } from "../components/ui/EmptyState";
import { SelectBox } from "../components/settings/controls";
import { AlertIcon, FollowIcon, FollowingIcon, PlayIcon, PlusIcon } from "../components/ui/icons";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { errorMessage } from "../lib/errors";
import { formatCount, formatRelative } from "../lib/format";
import { toast } from "../lib/toasts";
import type { ViewProps } from "../navigation";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import type { ChannelPage, ChannelSort, ChannelUpload } from "../sources/types";

const SORTS: [ChannelSort, string][] = [
  ["newest", "Newest to oldest"],
  ["oldest", "Oldest to newest"],
  ["popular", "Most popular"],
];

/** Uploads load on further while the end of the list is this close to the screen. */
const LOAD_AHEAD = "800px";

/** The uploads listed so far in one order, and how to get more. */
interface Listing {
  sort: ChannelSort;
  uploads: ChannelUpload[];
  more: string | null;
  loadingMore: boolean;
  moreError: string | null;
}

/**
 * A YouTube channel (podcasts, audiobooks, video essays, ...): its uploads, newest, oldest or
 * most popular first, more loading as the list scrolls; playable, and Follow.
 */
export function ChannelView({ channel }: ViewProps) {
  useEpisodes(); // played marks follow along (Android)
  const player = usePlayerState();
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; page: ChannelPage | null; error: string | null }>({
    status: "loading", page: null, error: null,
  });
  const [sort, setSort] = useState<ChannelSort>("newest");
  const [listing, setListing] = useState<Listing | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [moreAbout, setMoreAbout] = useState(false);
  const id = channel?.channelId ?? "";
  // Answers for another channel or order (the person moved on) are dropped.
  const asking = useRef("");
  const end = useRef<HTMLDivElement>(null);
  const fetching = useRef<string | null>(null);

  const load = async (order: ChannelSort) => {
    if (!id) return;
    const key = `${id}:${order}`;
    asking.current = key;
    setListing(null);
    // Another order keeps the channel's header; only the list reloads.
    setState((s) => ({ status: "loading", page: s.page?.id === id ? s.page : null, error: null }));
    try {
      const page = await channelApi.get(id, false, order);
      if (asking.current !== key) return;
      setState({ status: "ready", page, error: null });
      setListing({ sort: order, uploads: page.uploads, more: page.more ?? null, loadingMore: false, moreError: null });
    } catch (e) {
      if (asking.current !== key) return;
      setState((s) => ({ status: "error", page: s.page, error: errorMessage(e) }));
    }
  };

  const loadMore = async () => {
    if (!listing || !listing.more || listing.loadingMore || !state.page || fetching.current === listing.more) return;
    const key = asking.current;
    const { more: token } = listing;
    fetching.current = token;
    setListing({ ...listing, loadingMore: true, moreError: null });
    try {
      const next = await channelApi.more(id, state.page.name, token);
      if (asking.current !== key) return;
      setListing((l) => {
        if (!l || l.more !== token) return l;
        // A video can move between pages while reading: keep each once.
        const have = new Set(l.uploads.map((u) => u.sourceId));
        const added = next.uploads.filter((u) => !have.has(u.sourceId));
        return { ...l, uploads: [...l.uploads, ...added], more: next.more, loadingMore: false };
      });
    } catch (e) {
      if (asking.current !== key) return;
      setListing((l) => (l && l.more === token ? { ...l, loadingMore: false, moreError: errorMessage(e) } : l));
    } finally {
      if (fetching.current === token) fetching.current = null;
    }
  };

  useEffect(() => {
    setSelected(null);
    setMoreAbout(false);
    setSort("newest");
    setState({ status: "loading", page: null, error: null });
    void load("newest");
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps -- reload only for another channel

  // Near the end of the list: the next page.
  const canLoadMore = !!listing?.more && !listing.loadingMore && !listing.moreError;
  useEffect(() => {
    const el = end.current;
    if (!el || !canLoadMore || typeof IntersectionObserver === "undefined") return;
    const watcher = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && void loadMore(), { rootMargin: LOAD_AHEAD });
    watcher.observe(el);
    return () => watcher.disconnect();
  }); // every render: it follows the latest listing

  const changeSort = (order: ChannelSort) => {
    if (order === sort) return;
    setSort(order);
    setSelected(null);
    void load(order);
  };

  if (!channel) return null;

  if (state.status === "error" && !state.page) {
    return (
      <EmptyState
        icon={AlertIcon}
        title={`Couldn't open ${channel.name}`}
        action={
          <button type="button" onClick={() => void load(sort)} className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink">
            Try again
          </button>
        }
      >
        {state.error}
      </EmptyState>
    );
  }

  const page = state.page;
  // Home lists the channel among what you played lately (Android).
  const played = () =>
    void recentlyPlayed.played({ kind: "channel", id: channel.channelId, title: page?.name ?? channel.name, artworkUrls: page?.artworkUrl ? [page.artworkUrl] : [] });
  const uploads = listing?.uploads ?? [];
  const sortName = SORTS.find(([s]) => s === sort)![1];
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
              onClick={() => (queue.playAll(uploads, { shuffle: false }), played())}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
            >
              <PlayIcon size={16} /> {sort === "newest" ? "Play latest" : "Play"}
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

      <section aria-label={sort === "newest" ? "Latest uploads" : "Uploads"}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-xl font-medium">{sort === "newest" ? "Latest uploads" : "Uploads"}</h2>
          {page && <SelectBox label="Sort uploads" value={sort} options={SORTS} onChange={changeSort} />}
        </div>
        {state.status === "error" && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <p className="text-danger">Couldn't list them {sortName.toLowerCase()}: {state.error}</p>
            <button type="button" onClick={() => void load(sort)} className="underline hover:text-text">
              Try again
            </button>
          </div>
        )}
        {state.status === "loading" && <TrackListSkeleton />}
        {listing && uploads.length === 0 && <p className="text-sm text-muted">No playable uploads on this channel.</p>}
        {listing && uploads.length > 0 && (
          <TrackList
            label={`${page?.name ?? channel.name}: uploads, ${sortName.toLowerCase()}`}
            tracks={uploads}
            selectedId={selected}
            onSelect={setSelected}
            onActivate={(_, i) => (queue.playAll(uploads, { start: i }), played())}
            currentId={player.track?.sourceId ?? null}
            playing={player.status === "playing"}
            onTogglePlay={() => void playerActions.togglePlay()}
            stale={false}
            extras={[{ header: "Published", render: (t) => published(t as ChannelUpload) }]}
            badge={platform.isAndroid ? (t) => episodes.label(t) : undefined}
            menuActions={(t) => [
              { label: "Play now", onSelect: () => queue.playNow(t) },
              { label: "Play next", onSelect: () => queue.playNext(t) },
              { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
            ]}
          />
        )}
        {listing && (listing.more || listing.loadingMore) && (
          <div ref={end} className="flex justify-center py-4">
            {listing.loadingMore ? (
              <p role="status" className="text-sm text-muted">Loading more…</p>
            ) : (
              <div className="flex flex-col items-center gap-1">
                {listing.moreError && <p className="text-sm text-danger">Couldn't load more: {listing.moreError}</p>}
                <button type="button" onClick={() => void loadMore()} className="rounded-full border border-line px-4 py-1.5 text-sm hover:border-brass">
                  {listing.moreError ? "Try again" : "Load more"}
                </button>
              </div>
            )}
          </div>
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
