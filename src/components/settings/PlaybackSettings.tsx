import { lazy, Suspense, useState } from "react";
import { platform } from "../../platform";
import { useSettings, type StartMode } from "../../settings/settingsStore";
import { Slider } from "../ui/Slider";
import { saveSetting } from "./ApplicationSettings";
import { SelectBox, SettingRow, Switch } from "./controls";

/** Android only: left out of the Windows build. */
const AudioOptionRows = __EQUALIZER__ ? lazy(() => import("./AudioOptionRows").then((m) => ({ default: m.AudioOptionRows }))) : null;
const EqualizerRow = __EQUALIZER__ ? lazy(() => import("../eq/EqualizerRow").then((m) => ({ default: m.EqualizerRow }))) : null;

const START_MODES = [
  ["off", "Off"],
  ["remember", "As I left it"],
] as const satisfies readonly (readonly [StartMode, string])[];

/** Settings > Playback: what Tunewell starts with. */
export function PlaybackSettings() {
  const settings = useSettings();
  const [dragging, setDragging] = useState<number | null>(null);
  const volume = dragging ?? settings?.defaultVolume ?? 80;

  return (
    <div className="divide-y divide-line rounded-xl border border-line">
      <SettingRow label="Volume at startup" detail="Changing it doesn't affect what's playing now.">
        <div className="flex items-center gap-3">
          <Slider
            className="w-36"
            label="Volume at startup"
            value={volume}
            max={100}
            disabled={!settings}
            valueText={`${volume}%`}
            commitOnRelease
            onPreview={setDragging}
            onChange={(v) => void saveSetting("defaultVolume", Math.round(v))}
          />
          <span className="w-10 text-right text-sm tabular-nums text-muted">{volume}%</span>
        </div>
      </SettingRow>
      <SettingRow label="Shuffle at startup">
        <SelectBox
          label="Shuffle at startup"
          value={settings?.shuffleOnStart ?? "off"}
          options={START_MODES}
          disabled={!settings}
          onChange={(v) => void saveSetting("shuffleOnStart", v)}
        />
      </SettingRow>
      <SettingRow label="Repeat at startup">
        <SelectBox
          label="Repeat at startup"
          value={settings?.repeatOnStart ?? "off"}
          options={START_MODES}
          disabled={!settings}
          onChange={(v) => void saveSetting("repeatOnStart", v)}
        />
      </SettingRow>
      <SettingRow
        label="Skip sponsors"
        detail="Skips sponsor reads, self-promotion, subscribe reminders and the non-music parts of music videos, as marked by SponsorBlock's community. Play it brings a skipped part back. Only a short code derived from the video is sent, never which video it is."
      >
        <Switch
          label="Skip sponsors"
          checked={settings?.skipSponsors ?? true}
          disabled={!settings}
          onChange={(v) => void saveSetting("skipSponsors", v)}
        />
      </SettingRow>
      {AudioOptionRows && platform.isAndroid && (
        <Suspense fallback={null}>
          <AudioOptionRows />
        </Suspense>
      )}
      {EqualizerRow && platform.isAndroid && (
        <Suspense fallback={null}>
          <EqualizerRow />
        </Suspense>
      )}
    </div>
  );
}
