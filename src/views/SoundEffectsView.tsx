import { useEffect } from "react";
import {
  isSoundOn,
  SOUND_LIMITS,
  SOUND_OFF,
  SOUND_PRESETS,
  soundFx,
  soundPresetFor,
  useSoundFx,
} from "../audio/soundFx";
import { Switch } from "../components/settings/controls";
import { buttonRow } from "../components/ui/buttonRow";
import { PageHeader } from "../components/ui/PageHeader";

const percent = (v: number) => `${Math.round(v * 100)}%`;
const semitones = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v)} st`);

/** Speed, pitch, reverb and vocal removal (Android), with presets. They apply to every song until changed. */
export function SoundEffectsView() {
  const s = useSoundFx();
  const preset = soundPresetFor(s);
  useEffect(() => () => soundFx.flush(), []);

  return (
    <>
      <PageHeader title="Sound effects" />
      <div className="max-w-2xl space-y-5">
        <div role="group" aria-label="Presets" className={`${buttonRow} gap-2`}>
          {SOUND_PRESETS.map((p) => (
            <button
              key={p.name}
              type="button"
              aria-pressed={preset === p.name}
              onClick={() => soundFx.usePreset(p)}
              className={`rounded-full border px-3.5 py-1.5 text-sm ${
                preset === p.name ? "border-brass bg-brass font-semibold text-brass-ink" : "border-line text-muted hover:text-text"
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>

        <div className="space-y-4 rounded-xl border border-line px-4 py-4">
          <Row
            label="Speed"
            value={s.speed}
            {...SOUND_LIMITS.speed}
            text={`${Number(s.speed.toFixed(2))}×`}
            onChange={(speed) => soundFx.set({ speed })}
            reset={SOUND_OFF.speed}
          />
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm">Pitch follows speed</p>
              <p className="mt-0.5 text-xs text-muted">Slower is also lower, like a record. Off: the speed changes, the key doesn't.</p>
            </div>
            <Switch label="Pitch follows speed" checked={s.pitchWithSpeed} onChange={(pitchWithSpeed) => soundFx.set({ pitchWithSpeed })} />
          </div>
          <Row
            label="Pitch"
            value={s.pitchSemitones}
            {...SOUND_LIMITS.pitchSemitones}
            text={semitones(s.pitchSemitones)}
            onChange={(pitchSemitones) => soundFx.set({ pitchSemitones })}
            reset={0}
          />
        </div>

        <div className="space-y-4 rounded-xl border border-line px-4 py-4">
          <Row label="Reverb" value={s.reverb} min={0} max={1} step={0.05} text={percent(s.reverb)} onChange={(reverb) => soundFx.set({ reverb })} reset={0} />
          <Row
            label="Remove vocals"
            value={s.vocalRemoval}
            min={0}
            max={1}
            step={0.05}
            text={percent(s.vocalRemoval)}
            onChange={(vocalRemoval) => soundFx.set({ vocalRemoval })}
            reset={0}
          />
          <p className="text-xs text-muted">
            Removing vocals works on most studio recordings, where the voice sits in the middle of the mix. Instruments in the middle get
            quieter too; live and mono recordings keep their vocals.
          </p>
        </div>

        <div className="flex items-center justify-between gap-4">
          <p className="text-xs text-muted">Double-tap a slider to set it back. Effects stay on for every song until you turn them off.</p>
          <button
            type="button"
            disabled={!isSoundOn(s)}
            onClick={soundFx.reset}
            className="shrink-0 rounded-full bg-raised px-4 py-2 text-sm font-medium disabled:opacity-40"
          >
            Turn all off
          </button>
        </div>
      </div>
    </>
  );
}

interface RowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  text: string;
  reset: number;
  onChange: (value: number) => void;
}

function Row({ label, value, min, max, step, text, reset, onChange }: RowProps) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-sm">{label}</span>
        <span className="text-sm tabular-nums text-muted">{text}</span>
      </div>
      <input
        type="range"
        className="slider mt-1 w-full"
        aria-label={label}
        aria-valuetext={text}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ "--fill": `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(reset)}
      />
    </div>
  );
}

