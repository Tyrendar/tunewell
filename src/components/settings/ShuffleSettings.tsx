import { AVAILABLE_MODES, SHUFFLE_MODES, type ShuffleMode } from "../../queue/shuffle/engine";
import { MODE_INFO, shuffleSettings, SHUFFLE_LIMITS, useShuffleSettings } from "../../queue/shuffle/settings";
import { SelectBox, SettingRow } from "./controls";

const MODES = SHUFFLE_MODES.filter((m) => AVAILABLE_MODES.has(m)).map((m) => [m, MODE_INFO[m].name] as const);

const SEPARATION = Array.from({ length: SHUFFLE_LIMITS.artistSeparation.max + 1 }, (_, n) => [
  n,
  n === 0 ? "Off" : n === 1 ? "1 song" : `${n} songs`,
] as const);

const REPEAT_DAYS = [
  [1, "A day"],
  [7, "A week"],
  [30, "A month"],
] as const;

/** Settings > Shuffle (Android): the shuffle mode, and how Smart Shuffle orders songs. */
export function ShuffleSettings() {
  const s = useShuffleSettings();
  return (
    <div className="divide-y divide-line rounded-xl border border-line">
      <SettingRow label="Shuffle mode" detail={MODE_INFO[s.mode].detail}>
        <SelectBox<ShuffleMode> label="Shuffle mode" value={s.mode} options={MODES} onChange={(mode) => shuffleSettings.set({ mode })} />
      </SettingRow>
      <SettingRow label="Space out artists" detail="Smart: songs between two by the same artist, when the list has enough artists.">
        <SelectBox
          label="Space out artists"
          value={s.artistSeparation}
          options={SEPARATION}
          onChange={(artistSeparation) => shuffleSettings.set({ artistSeparation })}
        />
      </SettingRow>
      <SettingRow label="Hold back songs heard in the last" detail="Smart: they come later, not never.">
        <SelectBox
          label="Hold back songs heard in the last"
          value={s.avoidRepeatsDays}
          options={REPEAT_DAYS}
          onChange={(avoidRepeatsDays) => shuffleSettings.set({ avoidRepeatsDays })}
        />
      </SettingRow>
    </div>
  );
}
