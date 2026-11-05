import type { SourceTrack } from "../sources/types";
import { audioFx } from "./audioFx";
import { audioOptions, type AudioOptions } from "./audioOptions";
import { gainFor, loudness } from "./loudness";

export interface AudioOptionsTargets {
  /** The playing song (and a way to hear when it changes). */
  current(): SourceTrack | null;
  subscribe(listener: () => void): () => void;
  /** Trim silence in the native audio chain, and at songs' ends. */
  trim(enabled: boolean): void;
}

/**
 * Applies Settings > Playback's audio options (Android): each song's loudness gain as it
 * starts (at once when known, else when looked up: it glides in), and Trim silence.
 */
export function connectAudioOptions(targets: AudioOptionsTargets, deps = { audioFx, audioOptions, loudness }) {
  let playing: string | null = null;
  let options: AudioOptions = deps.audioOptions.getState();

  const level = (track: SourceTrack | null) => {
    if (!options.normalizeLoudness || !track) {
      deps.audioFx.setLoudness(0);
      return;
    }
    const key = `${track.source}:${track.sourceId}`;
    deps.audioFx.setLoudness(gainFor(deps.loudness.known(track)));
    void deps.loudness.of(track).then((db) => {
      if (playing === key && options.normalizeLoudness) deps.audioFx.setLoudness(gainFor(db));
    });
  };

  const onTrack = () => {
    const track = targets.current();
    const key = track ? `${track.source}:${track.sourceId}` : null;
    if (key === playing) return;
    playing = key;
    level(track);
  };

  const onOptions = () => {
    const next = deps.audioOptions.getState();
    const changed = next.normalizeLoudness !== options.normalizeLoudness;
    if (next.trimSilence !== options.trimSilence) targets.trim(next.trimSilence);
    options = next;
    if (changed) level(targets.current());
  };

  targets.trim(options.trimSilence);
  const stopTrack = targets.subscribe(onTrack);
  const stopOptions = deps.audioOptions.subscribe(onOptions);
  void Promise.all([deps.audioOptions.load(), deps.loudness.load()]).then(() => {
    onOptions();
    onTrack();
  });
  onTrack();
  return () => {
    stopTrack();
    stopOptions();
  };
}
