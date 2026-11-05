import { useEffect } from "react";
import { audioOptions, CROSSFADE_CHOICES, useAudioOptions, type AudioQuality } from "../../audio/audioOptions";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { SelectBox, SettingRow, Switch } from "./controls";

const QUALITIES = [
  ["high", "High"],
  ["normal", "Normal"],
  ["low", "Low"],
] as const satisfies readonly (readonly [AudioQuality, string])[];

const change = (patch: Parameters<typeof audioOptions.change>[0]) =>
  void audioOptions.change(patch).catch((e) => toast.show(`Couldn't save the setting: ${errorMessage(e)}`, "error"));

/** Settings > Playback (Android): volume levelling, trimming songs' silence, and audio quality per network. */
export function AudioOptionRows() {
  const options = useAudioOptions();
  useEffect(() => void audioOptions.load(), []);
  return (
    <>
      <SettingRow
        label="Even out loudness"
        detail="Plays songs at about the same loudness, so a quiet song and a loud one don't need the volume changed between them. Uses YouTube's measure of each song."
      >
        <Switch label="Even out loudness" checked={options.normalizeLoudness} onChange={(v) => change({ normalizeLoudness: v })} />
      </SettingRow>
      <SettingRow
        label="Trim silence"
        detail="Leaves out the silence at the start of songs, and moves on when the rest of a song is silent. Silence within a song is kept."
      >
        <Switch label="Trim silence" checked={options.trimSilence} onChange={(v) => change({ trimSilence: v })} />
      </SettingRow>
      <SettingRow
        label="Audio quality on Wi-Fi"
        detail="High is about 160 kbps (around 4 MB a song), Normal about 70 kbps (half), Low about 50 kbps. Downloaded playlists are always High."
      >
        <SelectBox label="Audio quality on Wi-Fi" value={options.qualityWifi} options={QUALITIES} onChange={(v) => change({ qualityWifi: v })} />
      </SettingRow>
      <SettingRow label="Audio quality on mobile data" detail="Also on any network Android counts as metered, like a phone's hotspot.">
        <SelectBox
          label="Audio quality on mobile data"
          value={options.dataSaver ? "low" : options.qualityMobile}
          options={QUALITIES}
          disabled={options.dataSaver}
          onChange={(v) => change({ qualityMobile: v })}
        />
      </SettingRow>
      <SettingRow
        label="Data saver"
        detail="On mobile data: Low quality, and the next song isn't fetched ahead of time (it may take a moment to start). Songs already saved play from the phone as they are."
      >
        <Switch label="Data saver" checked={options.dataSaver} onChange={(v) => change({ dataSaver: v })} />
      </SettingRow>
      <SettingRow label="Gapless playback" detail="Songs follow each other without a pause, so live albums and DJ mixes play as one.">
        <Switch label="Gapless playback" checked={options.gapless} onChange={(v) => change({ gapless: v })} />
      </SettingRow>
      <SettingRow
        label="Crossfade"
        detail="The end of a song fades into the start of the next. Never between songs of the same album (they stay gapless), and not for podcasts."
      >
        <SelectBox
          label="Crossfade"
          value={options.crossfadeSec}
          options={CROSSFADE_CHOICES.map((s) => [s, s === 0 ? "Off" : `${s} s`] as const)}
          onChange={(v) => change({ crossfadeSec: v })}
        />
      </SettingRow>
      <SettingRow label="Play when headphones connect" detail="Wired or USB headphones: what was playing carries on.">
        <Switch label="Play when headphones connect" checked={options.resumeOnWired} onChange={(v) => change({ resumeOnWired: v })} />
      </SettingRow>
      <SettingRow
        label="Play when Bluetooth connects"
        detail="A car, a speaker or Bluetooth earbuds: what was playing carries on. Works while Tunewell is open or playing in the background."
      >
        <Switch label="Play when Bluetooth connects" checked={options.resumeOnBluetooth} onChange={(v) => change({ resumeOnBluetooth: v })} />
      </SettingRow>
    </>
  );
}
