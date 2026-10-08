import { useEffect } from "react";
import { ReleaseShelf, TrackShelf } from "../components/home/Shelves";
import { EmptyState } from "../components/ui/EmptyState";
import { SparkleIcon } from "../components/ui/icons";
import { PageHeader } from "../components/ui/PageHeader";
import { recommendationsStore, useRecommendations } from "../recommendations/store";

/** New releases: from your artists first, then what's new and trending everywhere. */
export function NewReleasesView() {
  const r = useRecommendations();
  useEffect(() => {
    void recommendationsStore.load();
  }, []);
  const n = r.recs?.newReleases;
  const empty = n && n.fromYourArtists.length + n.singles.length + n.albums.length + n.trending.length === 0;

  return (
    <div className="space-y-10 pb-8">
      <PageHeader title="New releases">
        <button
          type="button"
          disabled={r.updating}
          onClick={() => void recommendationsStore.refresh()}
          className="rounded-full bg-raised px-3 py-1.5 text-xs font-medium hover:bg-line disabled:opacity-50"
        >
          {r.updating ? "Updating…" : "Refresh"}
        </button>
      </PageHeader>
      {r.error && <p className="text-sm text-danger">Couldn't update: {r.error}</p>}
      {(empty || (!n && !r.loading && !r.updating)) && (
        <EmptyState icon={SparkleIcon} title="Nothing to show yet">
          New releases appear here once Tunewell can reach YouTube Music.
        </EmptyState>
      )}
      {n && (
        <>
          <ReleaseShelf title="New from your artists" subtitle="This year and last, from the artists you listen to most" releases={n.fromYourArtists} />
          <ReleaseShelf title="New singles & EPs" releases={n.singles} />
          <ReleaseShelf title="New albums" releases={n.albums} />
          <TrackShelf title="Trending" tracks={n.trending} />
        </>
      )}
    </div>
  );
}
