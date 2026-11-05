import { artistRefsOf } from "../../artists/artistStore";
import { episodes, isEpisode } from "../../podcasts/episodes";
import { offline } from "../../cache/offline";
import { favoritesStore } from "../../favorites/useFavorites";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import type { NavigateTarget, ViewId } from "../../navigation";
import { platform } from "../../platform";
import { addToPlaylist } from "../../playlists/usePlaylists";
import { exclusions } from "../../recommendations/exclusions";
import type { SourceTrack } from "../../sources";
import { songInfo } from "../../tracks/songInfo";
import { describeRemoval } from "../playlists/DownloadButton";
import type { MenuAction } from "../ui/TrackMenu";

/**
 * What every song's ⋯ menu offers, wherever the song is (a list, the full-screen player):
 * add to a playlist, go to its artists, song info, remove its download, favorite, and the
 * taste profile. Views put their own actions (Play next, Remove from this playlist...) first.
 */
export function songActions(
  track: SourceTrack,
  options: { navigate: (view: ViewId, target?: NavigateTarget) => void; downloaded: boolean },
): MenuAction[] {
  const excluded = exclusions.isTrackExcluded(track);
  return [
    { label: "Add to playlist…", onSelect: () => addToPlaylist.open(track) },
    ...artistRefsOf(track).map((ref) => ({ label: `Go to ${ref.name}`, onSelect: () => options.navigate("artist", ref) })),
    { label: "Song info", onSelect: () => songInfo.open(track) },
    // Android: an episode (anything long) can be marked played, or not.
    ...(platform.isAndroid && isEpisode(track)
      ? [episodes.get(track)?.done
          ? { label: "Mark as unplayed", onSelect: () => episodes.mark(track, false) }
          : { label: "Mark as played", onSelect: () => episodes.mark(track, true) }]
      : []),
    ...(options.downloaded
      ? [{
          label: platform.hasOfflineDownloads ? "Remove download" : "Remove from cache",
          onSelect: () =>
            void offline.removeSongs([track]).then(
              (r) => toast.show(describeRemoval(r)),
              () => toast.show("Couldn't remove the song from the cache", "error"),
            ),
        }]
      : []),
    favoritesStore.isFavorite(track)
      ? { label: "Remove from favorites", onSelect: () => void favoritesStore.toggle(track) }
      : { label: "Add to favorites", onSelect: () => void favoritesStore.toggle(track) },
    {
      // Leave a song out of the taste profile (recommendations), or take it back in.
      label: excluded ? "Include in taste profile" : "Exclude from taste profile",
      onSelect: () =>
        void exclusions.setTrack(track, !excluded).then(
          () => toast.show(excluded ? `"${track.title}" counts for recommendations again` : `"${track.title}" won't shape your recommendations`),
          (e) => toast.show(`Couldn't change your taste profile: ${errorMessage(e)}`, "error"),
        ),
    },
  ];
}
