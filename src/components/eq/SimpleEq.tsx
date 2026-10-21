import { GRAPHIC_FREQS, GRAPHIC_RANGE, GRAPHIC_STEP, formatFreq, graphicBands, presetFor, SIMPLE_PRESETS } from "../../audio/eqPresets";
import { eqStore, simplePreampDb, type EqState } from "../../audio/eqStore";
import { buttonRow } from "../ui/buttonRow";
import { EqGraph } from "./EqGraph";

const signed = (db: number) => `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`;

/** Ten sliders an octave apart, with presets. Boosts lower the overall level so nothing distorts. */
export function SimpleEq({ eq }: { eq: EqState }) {
  const preset = presetFor(eq.gains);
  const lowered = -simplePreampDb(eq.gains);

  return (
    <div className="space-y-5">
      <div role="group" aria-label="Presets" className={`${buttonRow} gap-2`}>
        {SIMPLE_PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            aria-pressed={preset === p.name}
            onClick={() => eqStore.setGains(p.gains)}
            className={`rounded-full border px-3.5 py-1.5 text-sm ${
              preset === p.name ? "border-brass bg-brass text-brass-ink" : "border-line text-muted hover:text-text"
            }`}
          >
            {p.name}
          </button>
        ))}
      </div>

      <EqGraph bands={graphicBands(eq.gains)} preampDb={0} range={GRAPHIC_RANGE} label="Equalizer curve" dimmed={!eq.enabled} />

      <div className="space-y-1 rounded-xl border border-line px-4 py-3">
        {GRAPHIC_FREQS.map((freq, i) => {
          const gain = eq.gains[i];
          const name = `${formatFreq(freq)} Hz`;
          return (
            <div key={freq} className="flex items-center gap-3">
              <span className="w-14 shrink-0 text-sm tabular-nums text-muted">{name}</span>
              <input
                type="range"
                className="slider min-w-0 flex-1"
                aria-label={name}
                aria-valuetext={signed(gain)}
                min={-GRAPHIC_RANGE}
                max={GRAPHIC_RANGE}
                step={GRAPHIC_STEP}
                value={gain}
                style={{ "--fill": `${((gain + GRAPHIC_RANGE) / (2 * GRAPHIC_RANGE)) * 100}%` } as React.CSSProperties}
                onChange={(e) => eqStore.setGain(i, Number(e.target.value))}
                onDoubleClick={() => eqStore.setGain(i, 0)}
              />
              <span className="w-16 shrink-0 text-right text-sm tabular-nums">{signed(gain)}</span>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted">
        {preset ? `Preset: ${preset}.` : "Custom."} Double-tap a slider to set it back to 0 dB.
        {lowered > 0.05 && ` The volume is lowered by ${lowered.toFixed(1)} dB so the boosts don't distort.`}
      </p>
    </div>
  );
}
