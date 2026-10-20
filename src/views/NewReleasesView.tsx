import { useEffect } from "react";
import { followStore, useFollowing, type FollowedRelease, type FollowedUpload } from "../artists/followStore";
import { ReleaseShelf, Shelf, TrackShelf } from "../components/home/Shelves";
import { ArtistTile, ChannelTile } from "../components/search/ResultTiles";
import { EmptyState } from "../components/ui/EmptyState";
import { SparkleIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { recommendationsStore, useRecommendations } from "../recommendations/store";

/** New releases: from artists and channels you follow, then your artists, then what's new and trending everywhere. */
export function NewReleasesView() {
  const r = useRecommendations();
  const f = useFollowing();
  useEffect(() => {
    void recommendationsStore.load();
    void followStore.checkIfDue();
    // Leaving the page: what was new has been seen.
    return () => followStore.markSeen();
  }, []);
  const n = r.recs?.newReleases;
  const empty = n && n.fromYourArtists.length + n.singles.length + n.albums.length + n.trending.length === 0;
  const updating = r.updating || f.checking;
  // Seen on this visit: still marked until the page is left.
  const newCount = f.releases.filter((x) => x.foundAt > f.seenAt).length;
  const newUploads = f.uploads.filter((x) => x.foundAt > f.seenAt).length;
  const followedIds = new Set(f.releases.map((x) => x.id));

  return (
    <div className="space-y-10 pb-8">
      <PageHeader title="New releases">
        <button
          type="button"
          disabled={updating}
          onClick={() => {
            void recommendationsStore.refresh();
            void followStore.check();
          }}
          className="rounded-full bg-raised px-3 py-1.5 text-xs font-medium hover:bg-line disabled:opacity-50"
        >
          {updating ? "Updating…" : "Refresh"}
        </button>
      </PageHeader>
      {r.error && <p className="text-sm text-danger">Couldn't update: {r.error}</p>}
      {f.error && <p className="text-sm text-danger">Couldn't check the artists and channels you follow: {f.error}</p>}

      {f.loaded && f.artists.length === 0 && f.channels.length === 0 && (
        <p className="rounded-xl border border-line px-4 py-3 text-sm text-muted">
          Follow artists from their pages, or channels (podcasts, audiobooks, video essays) found in Search, to see what
          they release here first.
        </p>
      )}
      {f.artists.length > 0 && (
        <>
          <ReleaseShelf
            title="From artists you follow"
            subtitle={newCount > 0 ? `${newCount} new since you last looked` : "Their latest albums, singles and EPs"}
            releases={f.releases}
            isNew={(x) => ((x as FollowedRelease).foundAt ?? 0) > f.seenAt}
          />
          {f.loaded && f.releases.length === 0 && !f.checking && (
            <p className="text-sm text-muted">No new music from the artists you follow yet.</p>
          )}
        </>
      )}
      {f.channels.length > 0 && (
        <>
          <TrackShelf
            title="From channels you follow"
            subtitle={newUploads > 0 ? `${newUploads} new since you last looked` : "Their latest uploads"}
            tracks={f.uploads}
            isNew={(x) => ((x as FollowedUpload).foundAt ?? 0) > f.seenAt}
          />
          {f.loaded && f.uploads.length === 0 && !f.checking && (
            <p className="text-sm text-muted">No new uploads from the channels you follow in the last month.</p>
          )}
        </>
      )}
      {f.artists.length > 0 && (
        <Shelf title="Artists you follow" subtitle={`${f.artists.length} ${f.artists.length === 1 ? "artist" : "artists"}`}>
          {f.artists.map((a) => (
            <ArtistTile key={a.id} artist={a} />
          ))}
        </Shelf>
      )}
      {f.channels.length > 0 && (
        <Shelf title="Channels you follow" subtitle={`${f.channels.length} ${f.channels.length === 1 ? "channel" : "channels"}`}>
          {f.channels.map((c) => (
            <ChannelTile key={c.id} channel={{ ...c, subscribers: null, description: null }} />
          ))}
        </Shelf>
      )}

      {(empty || (!n && !r.loading && !r.updating)) && (
        <EmptyState icon={SparkleIcon} title="Nothing to show yet">
          New releases appear here once Tunewell can reach YouTube Music.
        </EmptyState>
      )}
      {n && (
        <>
          <ReleaseShelf
            title="New from your artists"
            subtitle="This year and last, from the artists you listen to most"
            releases={n.fromYourArtists.filter((x) => !followedIds.has(x.id))}
          />
          <ReleaseShelf title="New singles & EPs" releases={n.singles.filter((x) => !followedIds.has(x.id))} />
          <ReleaseShelf title="New albums" releases={n.albums.filter((x) => !followedIds.has(x.id))} />
          <TrackShelf title="Trending" tracks={n.trending} />
        </>
      )}
    </div>
  );
}
