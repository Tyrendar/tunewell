import type { SourceTrack } from "../sources/types";
import { audioFx } from "./audioFx";
import { audioOptions, qualityFor, type AudioOptions, type AudioQuality } from "./audioOptions";
import { gainFor, loudness } from "./loudness";
import { networkPolicy } from "./networkPolicy";

export interface AudioOptionsTargets {
  /** The playing song (and a way to hear when it changes). */
  current(): SourceTrack | null;
  subscribe(listener: () => void): () => void;
  /** Trim silence in the native audio chain, and at songs' ends. */
  trim(enabled: boolean): void;
  /** The quality songs are fetched in from now on. */
  quality(quality: AudioQuality): void;
  /** Whether the network is metered now, and when that changes. */
  metered(): Promise<boolean>;
  onMeteredChange(listener: (metered: boolean) => void): void;
}

/**
 * Applies Settings > Playback's audio options (Android): each song's loudness gain as it
 * starts (at once when known, else when looked up: it glides in), Trim silence, and the
 * audio quality and data saver for the network in use.
 */
export function connectAudioOptions(targets: AudioOptionsTargets, deps = { audioFx, audioOptions, loudness }) {
  let playing: string | null = null;
  let options: AudioOptions = deps.audioOptions.getState();
  let metered = false;
  let sentQuality: AudioQuality | null = null;

  const network = () => {
    const q = qualityFor(options, metered);
    networkPolicy.setSavingData(metered && options.dataSaver);
    if (q === sentQuality) return;
    sentQuality = q;
    targets.quality(q);
  };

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
    network();
  };

  targets.trim(options.trimSilence);
  targets.onMeteredChange((m) => {
    metered = m;
    network();
  });
  void targets.metered().then(
    (m) => {
      metered = m;
      network();
    },
    () => network(),
  );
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
