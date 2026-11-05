import { useEffect } from "react";
import { audioOptions, useAudioOptions } from "../../audio/audioOptions";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { SettingRow, Switch } from "./controls";

const change = (patch: Parameters<typeof audioOptions.change>[0]) =>
  void audioOptions.change(patch).catch((e) => toast.show(`Couldn't save the setting: ${errorMessage(e)}`, "error"));

/** Settings > Playback (Android): volume levelling, and trimming songs' silence. */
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
    </>
  );
}
