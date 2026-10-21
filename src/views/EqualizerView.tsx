import { useEffect } from "react";
import { eqStore, useEq, type EqMode } from "../audio/eqStore";
import { AdvancedEq } from "../components/eq/AdvancedEq";
import { SimpleEq } from "../components/eq/SimpleEq";
import { Switch } from "../components/settings/controls";
import { PageHeader } from "../components/ui/PageHeader";

const MODES: [EqMode, string][] = [
  ["simple", "Simple"],
  ["advanced", "Advanced"],
];

/** The equalizer: on/off, which of the two is in use, and that one's controls. */
export function EqualizerView() {
  const eq = useEq();
  useEffect(() => void eqStore.load(), []);
  useEffect(() => () => eqStore.flush(), []);

  return (
    <>
      <PageHeader title="Equalizer" />
      <div className="max-w-2xl space-y-5">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3">
          <div>
            <p className="text-sm">Equalizer</p>
            <p className="mt-0.5 text-xs text-muted">Changes only Tunewell's sound, on every output: speaker, headphones and Bluetooth.</p>
          </div>
          <Switch label="Equalizer on" checked={eq.enabled} onChange={eqStore.setEnabled} />
        </div>

        <div role="radiogroup" aria-label="Equalizer type" className="grid grid-cols-2 rounded-full border border-line p-1">
          {MODES.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={eq.mode === mode}
              onClick={() => eqStore.setMode(mode)}
              className={`rounded-full py-1.5 text-sm ${eq.mode === mode ? "bg-brass font-semibold text-brass-ink" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>

        {!eq.enabled && <p className="text-xs text-muted">The equalizer is off: changes are kept and heard once it's switched on.</p>}

        {eq.mode === "simple" ? <SimpleEq eq={eq} /> : <AdvancedEq eq={eq} />}
      </div>
    </>
  );
}
