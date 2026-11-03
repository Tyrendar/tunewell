import { useEffect } from "react";
import { ReleaseShelf, Shelf, TrackShelf } from "../components/home/Shelves";
import { ArtistsForYouShelf } from "../components/metadata/ArtistPicks";
import { EmptyState } from "../components/ui/EmptyState";
import { HomeIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { formatRelative } from "../lib/format";
import { libraryStore, useLibraryState } from "../library/useLibrary";
import { toSourceTrack } from "../library/types";
import type { ViewProps } from "../navigation";
import { platform } from "../platform";
import type { Moment } from "../recommendations/context";
import { trackKey } from "../recommendations/profile";
import { recommendationsStore, useRecommendations } from "../recommendations/store";
import type { SourceTrack } from "../sources/types";
import { useFollowing } from "../artists/followStore";
import { likedGenres, useLikedGenres } from "../taste/likedGenres";
import { RecentGrid } from "../components/home/RecentGrid";
import { MadeForYou } from "../components/mixes/MadeForYou";
import { mixesStore } from "../mixes/store";

const SHELF_SIZE = 12;

/** The time-of-day shelf's title: "Your evening", "Weekend morning", "Late night". */
/** Android's Home greets you, as Spotify's does: "Good evening". */
export function greeting(at: number): string {
  const h = new Date(at).getHours();
  return h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 18 ? "Good afternoon" : "Good evening";
}

function momentTitle(m: Moment): string {
  if (m.part === "night") return m.weekend ? "Weekend night" : "Late night";
  return m.weekend ? `Weekend ${m.part}` : `Your ${m.part}`;
}

export function HomeView({ onNavigate }: ViewProps) {
  const recent = useLibraryState().recently_played;
  const r = useRecommendations();

  useEffect(() => {
    void libraryStore.load("recently_played");
    void recommendationsStore.load();
    if (platform.isAndroid) void likedGenres.load();
  }, []);
  const liked = useLikedGenres();
  const following = useFollowing();
  // Android: until you've said what you like, Home asks (it's quicker than playing songs).
  const askTaste = platform.isAndroid && following.loaded && liked.length === 0 && following.artists.length < 3;
  // Android: the mixes made for you are made again when due, from the latest recommendations.
  const recsMadeAt = r.recs?.generatedAt;
  useEffect(() => {
    if (platform.isAndroid && recsMadeAt) void mixesStore.update();
  }, [recsMadeAt]);

  const recentTracks = recent.tracks.slice(0, SHELF_SIZE).map(toSourceTrack);
  const recs = r.recs;
  // Why each song is recommended (Android, with music info).
  const reasonOf = recs?.reasons ? (t: SourceTrack) => recs.reasons?.[trackKey(t)] : undefined;
  // Where each came from: kept with it in the queue, to learn which kinds work for you (Android).
  const originOf = recs?.origins ? (t: SourceTrack) => recs.origins?.[trackKey(t)] : undefined;
  const personal = recs && (recs.recommended.length > 0 || recs.rediscover.length > 0);
  const newReleases = recs ? [...recs.newReleases.fromYourArtists, ...recs.newReleases.singles, ...recs.newReleases.albums].slice(0, SHELF_SIZE) : [];
  const nothingYet = recentTracks.length === 0 && !personal && (recent.status === "ready" || recent.status === "error") && !r.loading && !r.updating;

  // Phones: the top of Home is for music. Refresh sits by "Recommended for you", and the
  // header only speaks up while updating or after a failure.
  const refreshLink = (
    <button
      type="button"
      disabled={r.updating}
      onClick={() => void recommendationsStore.refresh()}
      className="text-sm text-muted hover:text-text disabled:opacity-50"
    >
      Refresh
    </button>
  );
  const quiet = platform.isTouch && !r.updating && !r.error && !!recs?.recommended.length;

  return (
    <div className="space-y-10 pb-8">
      <PageHeader title={platform.isAndroid ? greeting(Date.now()) : "Home"}>
        {!quiet && (
        <div className="flex items-center gap-3 text-xs text-muted" aria-live="polite">
          {r.updating ? (
            <span>Updating recommendations…</span>
          ) : r.error ? (
            <span className="text-danger">Couldn't update recommendations: {r.error}</span>
          ) : recs ? (
            <span>Recommendations updated {formatRelative(recs.generatedAt)}</span>
          ) : null}
          {(!platform.isTouch || !recs?.recommended.length) && (
            <button
              type="button"
              disabled={r.updating}
              onClick={() => void recommendationsStore.refresh()}
              className="rounded-full bg-raised px-3 py-1.5 text-xs font-medium text-text hover:bg-line disabled:opacity-50"
            >
              Refresh
            </button>
          )}
        </div>
        )}
      </PageHeader>

      {askTaste && (
        <section aria-label="Your taste" className="rounded-2xl bg-raised p-5">
          <h2 className="font-display text-xl font-medium">Tell Tunewell what you like</h2>
          <p className="mt-1 text-sm text-muted">Pick a few genres and artists, and recommendations start from them.</p>
          <button type="button" onClick={() => onNavigate("taste")} className="mt-4 rounded-full bg-brass px-5 py-2 text-sm font-semibold text-brass-ink">
            Pick genres and artists
          </button>
        </section>
      )}

      {nothingYet && (
        <EmptyState icon={HomeIcon} title="Nothing here yet">
          Search for a song and play it. What you listen to shapes what appears here.
        </EmptyState>
      )}

      {platform.isAndroid && <RecentGrid />}
      {platform.isAndroid && <MadeForYou />}

      <TrackShelf
        title="Recently played"
        tracks={recentTracks}
        action={
          <button type="button" onClick={() => onNavigate("library")} className="text-sm text-muted hover:text-text">
            Show all
          </button>
        }
      />

      {r.loading && !recs && <ShelfSkeleton title="Recommended for you" />}
      {recs && (
        <>
          <TrackShelf
            title="Recommended for you"
            subtitle="Mostly artists you love, with a few new ones"
            tracks={recs.recommended}
            action={platform.isTouch ? refreshLink : undefined}
            reasonOf={reasonOf} originOf={originOf}
          />
          {recs.moment && recs.rightNow && (
            <TrackShelf
              title={momentTitle(recs.moment)}
              subtitle="What you play around this time, and new songs that fit"
              tracks={recs.rightNow}
              reasonOf={reasonOf} originOf={originOf}
            />
          )}
          {platform.isAndroid && <ArtistsForYouShelf onNavigate={onNavigate} />}
          {recs.becauseYouListen && (
            <TrackShelf title={`Because you listen to ${recs.becauseYouListen.artist}`} tracks={recs.becauseYouListen.tracks} reasonOf={reasonOf} originOf={originOf} />
          )}
          {recs.moreLikeThis && <TrackShelf title={`More like ${recs.moreLikeThis.seed.title}`} tracks={recs.moreLikeThis.tracks} reasonOf={reasonOf} originOf={originOf} />}
          <TrackShelf title="Discover" subtitle="Artists new to you" tracks={recs.discover} reasonOf={reasonOf} originOf={originOf} />
          {recs.genreDeeper && (
            <TrackShelf title={`More ${recs.genreDeeper.genre}`} subtitle="Artists in a genre you like, new to you" tracks={recs.genreDeeper.tracks} reasonOf={reasonOf} originOf={originOf} />
          )}
          {recs.genreNext && (
            <TrackShelf
              title={`Next to ${recs.genreNext.near}: ${recs.genreNext.genre}`}
              subtitle="A genre that goes with what you play"
              tracks={recs.genreNext.tracks}
              reasonOf={reasonOf} originOf={originOf}
            />
          )}
          <TrackShelf title="Rediscover" subtitle="Songs you loved but haven't played in a while" tracks={recs.rediscover} />
          <ReleaseShelf
            title="New releases"
            releases={newReleases}
            action={
              <button type="button" onClick={() => onNavigate("new")} className="text-sm text-muted hover:text-text">
                See all
              </button>
            }
          />
          {!personal && <TrackShelf title="Trending" tracks={recs.newReleases.trending.slice(0, SHELF_SIZE)} />}
          {!personal && recentTracks.length > 0 && (
            <p className="text-sm text-muted">Listen to a few more songs and personal recommendations will appear here.</p>
          )}
        </>
      )}
    </div>
  );
}

function ShelfSkeleton({ title }: { title: string }) {
  return (
    <Shelf title={title}>
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="w-40 shrink-0 p-2" aria-hidden="true">
          <div className="aspect-square w-full animate-pulse rounded-lg bg-raised" />
          <div className="mt-3 h-3 w-3/4 animate-pulse rounded bg-raised" />
        </li>
      ))}
    </Shelf>
  );
}
