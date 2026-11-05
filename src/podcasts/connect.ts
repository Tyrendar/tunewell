import type { SourceTrack } from "../sources/types";
import { CHAPTERS_MIN_SEC, chapters } from "./chapters";
import { connectEpisodes, episodes } from "./episodes";
import { showSpeeds } from "./showSpeed";
import { shows } from "./shows";

/** Asked about a song's chapters this long after it starts playing (its stream is resolved by then). */
const CHAPTERS_AFTER_SEC = 3;

type PlayerLike = Parameters<typeof connectEpisodes>[0];

/**
 * Podcasts and other long listening (Android): where episodes got to and played marks, each
 * show's own speed, chapters, and new episodes of your shows (checked now and every hour,
 * as due).
 */
export function connectPodcasts(player: PlayerLike, notify: (message: string) => void): () => void {
  const stopEpisodes = connectEpisodes(player, episodes);
  void showSpeeds.load();
  void chapters.load();

  let playId = -1;
  let askedChapters = -1;
  const stopPlayer = player.subscribe(() => {
    const s = player.getState();
    if (s.playId !== playId) {
      playId = s.playId;
      showSpeeds.playing(s.track, s.durationSec);
    }
    if (s.status === "ready" && s.track) showSpeeds.playing(s.track, s.durationSec); // its length is known now
    const track: SourceTrack | null = s.track;
    if (track && askedChapters !== s.playId && s.status === "playing" && s.durationSec >= CHAPTERS_MIN_SEC && s.positionSec >= CHAPTERS_AFTER_SEC) {
      askedChapters = s.playId;
      void chapters.find(track);
    }
  });

  const check = () =>
    void shows.checkIfDue().then(
      (found) => found > 0 && notify(`${found} new ${found === 1 ? "episode" : "episodes"} of your shows. See Shows.`),
      () => {},
    );
  check();
  const timer = setInterval(check, 60 * 60 * 1000);

  return () => {
    stopEpisodes();
    stopPlayer();
    clearInterval(timer);
  };
}
