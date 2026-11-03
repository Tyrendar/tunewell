import { useEffect, useState } from "react";
import { recentlyPlayed } from "../home/recentlyPlayed";
import { TrackList, TrackListSkeleton } from "../components/tracks/TrackList";
import { TrackArtwork } from "../components/ui/Artwork";
import { EmptyState } from "../components/ui/EmptyState";
import { AlertIcon, FollowIcon, FollowingIcon, PlayIcon, ShuffleIcon, SparkleIcon } from "../components/ui/icons";
import { toast } from "../lib/toasts";
import { followStore, useFollowing } from "../artists/followStore";
import { artistStore, useArtistState } from "../artists/artistStore";
import type { ViewProps } from "../navigation";
import { platform } from "../platform";
import { playerActions, usePlayerState } from "../player/usePlayer";
import { queue } from "../queue/useQueue";
import type { ArtistPage, Release, SourceTrack } from "../sources/types";
import { buttonRow } from "../components/ui/buttonRow";
import { ArtistGenres } from "../components/metadata/ArtistGenres";
import { SimilarArtists } from "../components/metadata/ArtistPicks";
import { useMetadata } from "../metadata/store";
import { artistKey } from "../recommendations/profile";
import { ChannelView } from "./ChannelView";

const POPULAR_SHOWN = 5;

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

/** An artist's page: popular songs, albums, singles, songs they appear on, similar artists. */
/** Home lists the artist among what you played lately (Android). */
const playedArtist = (page: ArtistPage) =>
  void recentlyPlayed.played({ kind: "artist", id: page.id, title: page.name, artworkUrls: page.artworkUrl ? [page.artworkUrl] : [] });

export function ArtistView({ artist, onNavigate }: ViewProps) {
  const s = useArtistState();
  const meta = useMetadata();
  const [showAllPopular, setShowAllPopular] = useState(false);
  const [moreAbout, setMoreAbout] = useState(false);
  const [openRelease, setOpenRelease] = useState<string | null>(null);
  const key = artist ? artist.id ?? artist.name : "";

  useEffect(() => {
    if (!artist) return;
    setShowAllPopular(false);
    setMoreAbout(false);
    setOpenRelease(null);
    void artistStore.open(artist);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- reopen only for another artist

  if (!artist) return null;
  // The store holds the last artist opened: until this one's open starts (the effect above),
  // that's another artist's page or failure, which mustn't show here (as a page, or as "not an
  // artist" turning this one into a channel).
  const mine = s.ref !== null && (s.ref.id ?? s.ref.name) === key;
  const status = mine ? s.page.status : "loading";
  const page = mine ? s.page.value : null;

  if (status === "error") {
    // Channels that aren't music artists (podcasts, video essays, ...) have no artist page:
    // their channel page is shown instead. Video results credit their channel like an artist.
    // Only when YouTube Music says so ("not found"): any other failure (offline, a hiccup)
    // is reported with Try again, so a music artist is never shown as a bare channel.
    if (artist.id && CHANNEL_ID.test(artist.id) && s.page.code === "not_found") {
      return <ChannelView channel={{ channelId: artist.id, name: artist.name }} onNavigate={onNavigate} />;
    }
    return (
      <EmptyState
        icon={AlertIcon}
        title={`Couldn't load ${artist.name}`}
        action={
          <button type="button" onClick={() => void artistStore.open(artist)} className="rounded-full bg-text px-5 py-2 text-sm font-semibold text-ink">
            Try again
          </button>
        }
      >
        {s.page.error}
      </EmptyState>
    );
  }
  if (!page) {
    return (
      <div aria-busy="true">
        <div className="mb-8 flex items-end gap-6">
          <div className="h-40 w-40 animate-pulse rounded-full bg-raised" />
          <div>
            <p className="text-xs text-muted">Artist</p>
            <h1 className="mt-1 font-display text-4xl font-semibold tracking-tight lg:text-5xl">{artist.name}</h1>
          </div>
        </div>
        <TrackListSkeleton rows={5} />
      </div>
    );
  }

  const popular = showAllPopular ? page.popular : page.popular.slice(0, POPULAR_SHOWN);
  const hasMetaSimilar = (meta.byKey.get(artistKey(page.name))?.similar.length ?? 0) > 0;
  const toggleRelease = (r: Release) => {
    // On a phone the tracks would open below every cover, out of sight: the album gets its own page.
    if (platform.isTouch) return onNavigate("collection", { kind: "album", id: r.id, title: r.title });
    const next = openRelease === r.id ? null : r.id;
    setOpenRelease(next);
    if (next) void artistStore.openAlbum(next);
  };

  return (
    <div className="space-y-10 pb-8">
      <header className="flex flex-wrap items-end gap-6">
        <TrackArtwork
          track={{ sourceId: page.id, artworkUrl: page.artworkUrl }}
          size="large"
          className="w-40 rounded-full shadow-2xl shadow-black/40"
        />
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-xs font-medium text-muted">Artist</p>
          <h1 className="mt-1 truncate font-display text-4xl font-semibold tracking-tight lg:text-5xl">{page.name}</h1>
          {platform.isAndroid && <ArtistGenres name={page.name} titles={page.popular.map((t) => t.title)} />}
          {page.description && (
            <p className={`mt-2 max-w-2xl text-sm text-muted ${moreAbout ? "" : "line-clamp-2"}`}>
              {page.description}{" "}
            </p>
          )}
          {page.description && page.description.length > 160 && (
            <button type="button" onClick={() => setMoreAbout((v) => !v)} className="text-xs text-muted underline hover:text-text">
              {moreAbout ? "Less" : "More"}
            </button>
          )}
          <div className={`mt-5 ${buttonRow} items-center gap-3`}>
            <button
              type="button"
              disabled={page.popular.length === 0}
              onClick={() => (queue.playAll(page.popular, { shuffle: false }), playedArtist(page))}
              className="inline-flex items-center gap-2 rounded-full bg-brass px-5 py-2.5 text-sm font-semibold text-brass-ink transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
            >
              <PlayIcon size={16} /> Play
            </button>
            <button
              type="button"
              disabled={page.popular.length === 0}
              onClick={() => (queue.playAll(page.popular, { shuffle: true }), playedArtist(page))}
              className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line disabled:opacity-40"
            >
              <ShuffleIcon size={16} /> Shuffle
            </button>
            <FollowButton page={page} />
            {platform.isAndroid && (
              <button
                type="button"
                onClick={() => onNavigate("maker", { name: page.name, id: page.id })}
                className="inline-flex items-center gap-2 rounded-full bg-raised px-5 py-2.5 text-sm font-medium hover:bg-line"
              >
                <SparkleIcon size={16} /> Make a playlist
              </button>
            )}
          </div>
        </div>
      </header>

      {page.popular.length > 0 && (
        <Section title="Popular">
          <Songs label="Popular" tracks={popular} playFrom={page.popular} />
          {page.popular.length > POPULAR_SHOWN && (
            <button type="button" onClick={() => setShowAllPopular((v) => !v)} className="mt-2 text-sm text-muted hover:text-text">
              {showAllPopular ? "Show less" : `Show all ${page.popular.length}`}
            </button>
          )}
        </Section>
      )}

      {page.albums.length > 0 && (
        <Section title="Albums">
          <Releases releases={page.albums} open={openRelease} onToggle={toggleRelease} />
        </Section>
      )}
      {page.singles.length > 0 && (
        <Section title="Singles & EPs">
          <Releases releases={page.singles} open={openRelease} onToggle={toggleRelease} />
        </Section>
      )}

      {page.appearsOn.length > 0 && (
        <Section title="Appears on">
          <Songs label="Appears on" tracks={page.appearsOn} playFrom={page.appearsOn} />
        </Section>
      )}

      {/* Android: Last.fm's similar artists with what they share, once known; until then the source's. */}
      {platform.isAndroid && <SimilarArtists name={page.name} related={page.related} onNavigate={onNavigate} />}
      {page.related.length > 0 && !(platform.isAndroid && hasMetaSimilar) && (
        <Section title="Similar artists">
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-5">
            {page.related.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => onNavigate("artist", { name: a.name, id: a.id })}
                  className="w-full rounded-xl p-2 text-center transition-colors hover:bg-raised"
                >
                  <TrackArtwork track={{ sourceId: a.id, artworkUrl: a.artworkUrl }} size="large" className="w-full rounded-full" />
                  <span className="mt-3 block truncate text-sm font-medium">{a.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {page.popular.length + page.albums.length + page.singles.length + page.appearsOn.length === 0 && (
        <p className="text-sm text-muted">YouTube Music has no songs listed for {page.name}.</p>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-3 font-display text-xl font-medium">{title}</h2>
      {children}
    </section>
  );
}

/** A list of songs; double-click plays from that song through the rest of `playFrom`. */
function Songs({ label, tracks, playFrom }: { label: string; tracks: SourceTrack[]; playFrom: SourceTrack[] }) {
  const player = usePlayerState();
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <TrackList
      label={label}
      tracks={tracks}
      selectedId={selected}
      onSelect={setSelected}
      onActivate={(_, i) => queue.playAll(playFrom, { start: i })}
      currentId={player.track?.sourceId ?? null}
      playing={player.status === "playing"}
      onTogglePlay={() => void playerActions.togglePlay()}
      stale={false}
      menuActions={(t) => [
        { label: "Play now", onSelect: () => queue.playNow(t) },
        { label: "Play next", onSelect: () => queue.playNext(t) },
        { label: "Add to queue", onSelect: () => queue.addToQueue(t) },
      ]}
    />
  );
}

/** Album or single covers; the open one shows its tracks underneath. */
function Releases({ releases, open, onToggle }: { releases: Release[]; open: string | null; onToggle: (r: Release) => void }) {
  const s = useArtistState();
  const opened = releases.find((r) => r.id === open);
  const album = opened ? s.albums[opened.id] : undefined;
  return (
    <>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
        {releases.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              aria-expanded={platform.isTouch ? undefined : open === r.id}
              onClick={() => onToggle(r)}
              className={`w-full rounded-xl p-2 text-left transition-colors hover:bg-raised ${open === r.id ? "bg-raised" : ""}`}
            >
              <TrackArtwork track={{ sourceId: r.id, artworkUrl: r.artworkUrl }} size="large" className="w-full rounded-lg" />
              <span className="mt-3 block truncate text-sm font-medium">{r.title}</span>
              <span className="block truncate text-xs text-muted">{[r.kind, r.year].filter(Boolean).join(", ")}</span>
            </button>
          </li>
        ))}
      </ul>
      {opened && (
        <div className="mt-4 rounded-xl border border-line p-4" aria-label={opened.title}>
          <div className="mb-3 flex items-center justify-between gap-4">
            <p className="font-medium">{opened.title}</p>
            {album?.status === "ready" && album.value && album.value.tracks.length > 0 && (
              <button
                type="button"
                onClick={() => queue.playAll(album.value!.tracks)}
                className="inline-flex items-center gap-2 rounded-full bg-brass px-4 py-1.5 text-sm font-semibold text-brass-ink"
              >
                <PlayIcon size={14} /> Play
              </button>
            )}
          </div>
          {album?.status === "error" && <p className="text-sm text-danger">Couldn't load it: {album.error}</p>}
          {(!album || album.status === "loading") && <TrackListSkeleton rows={4} />}
          {album?.status === "ready" && album.value && <Songs label={opened.title} tracks={album.value.tracks} playFrom={album.value.tracks} />}
        </div>
      )}
    </>
  );
}

/** Follow / Following: followed artists' new releases show under New releases. */
function FollowButton({ page }: { page: ArtistPage }) {
  const following = useFollowing().artists.some((a) => a.id === page.id);
  useEffect(() => {
    void followStore.load();
  }, []);
  return (
    <button
      type="button"
      aria-pressed={following}
      onClick={() => {
        if (following) {
          void followStore.unfollow(page.id);
        } else {
          void followStore.follow(page);
          toast.show(`Following ${page.name}. Their new music shows under New releases.`);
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
