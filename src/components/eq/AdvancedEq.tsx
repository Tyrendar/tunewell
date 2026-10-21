import { useEffect, useId, useState } from "react";
import { parseApo, toApo } from "../../audio/apoFormat";
import { BAND_TYPES, LIMITS, maxBoostDb, usesGain, type Band, type BandChannel, type BandType } from "../../audio/eq";
import { graphicBands } from "../../audio/eqPresets";
import { eqStore, newBandId, simplePreampDb, type EqState } from "../../audio/eqStore";
import { toast } from "../../lib/toasts";
import { SelectBox, Switch } from "../settings/controls";
import { buttonRow } from "../ui/buttonRow";
import { ConfirmDialog, Dialog, PRIMARY, PromptDialog, SECONDARY } from "../ui/Dialog";
import { CloseIcon, PlusIcon } from "../ui/icons";
import { EqGraph } from "./EqGraph";

const RANGE = 24;

const TYPE_NAMES: Record<BandType, string> = {
  peaking: "Peak",
  lowshelf: "Low shelf",
  highshelf: "High shelf",
  lowpass: "Low-pass",
  highpass: "High-pass",
  notch: "Notch",
};
const TYPE_OPTIONS = BAND_TYPES.map((t) => [t, TYPE_NAMES[t]] as const);
const CHANNEL_OPTIONS = [
  ["both", "L + R"],
  ["left", "Left"],
  ["right", "Right"],
] as const satisfies readonly (readonly [BandChannel, string])[];

/** Where a new band goes: an octave-ish gap in the bands there are, starting at 1 kHz. */
function freeFrequency(bands: Band[]): number {
  const candidates = [1000, 250, 4000, 63, 125, 500, 2000, 8000, 16000, 31];
  const far = (f: number) => bands.every((b) => Math.abs(Math.log2(b.freq / f)) > 0.7);
  return candidates.find(far) ?? 1000;
}

/** A number typed in; applied on Enter or leaving the field (half-typed values aren't). */
function NumberField({ label, name, value, unit, min, max, digits, onCommit, disabled }: {
  label: string;
  /** What a screen reader calls it (e.g. "Band 2 gain"). */
  name: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  digits: number;
  onCommit: (value: number) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const shown = String(Number(value.toFixed(digits)));
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const v = Number(text.replace(",", "."));
    if (text.trim() === "" || !Number.isFinite(v)) setText(shown);
    else {
      const clamped = Math.min(max, Math.max(min, v));
      onCommit(clamped);
      setText(String(Number(clamped.toFixed(digits))));
    }
  };
  return (
    <label htmlFor={id} className={`flex min-w-0 flex-col gap-1 text-xs text-muted ${disabled ? "opacity-40" : ""}`}>
      {label}
      <span className="flex items-center rounded-lg border border-line bg-raised focus-within:border-brass">
        <input
          id={id}
          aria-label={name}
          inputMode="decimal"
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          onFocus={(e) => e.target.select()}
          className="w-full min-w-0 bg-transparent px-2 py-1.5 text-sm tabular-nums text-text focus:outline-none"
        />
        <span className="pr-2 text-xs">{unit}</span>
      </span>
    </label>
  );
}

function BandCard({ band, index, selected, onSelect }: { band: Band; index: number; selected: boolean; onSelect: () => void }) {
  const set = (change: Partial<Band>) => eqStore.updateBand(band.id, change);
  return (
    <li
      onFocus={onSelect}
      onPointerDown={onSelect}
      className={`rounded-xl border px-3 py-3 ${selected ? "border-brass" : "border-line"}`}
    >
      <div className="flex items-center gap-2">
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${selected ? "bg-brass text-brass-ink" : "bg-raised"}`}>
          {index + 1}
        </span>
        <SelectBox label={`Band ${index + 1} type`} value={band.type} options={TYPE_OPTIONS} onChange={(type) => set({ type })} />
        <SelectBox label={`Band ${index + 1} channel`} value={band.channel} options={CHANNEL_OPTIONS} onChange={(channel) => set({ channel })} />
        <span className="flex-1" />
        <Switch label={`Band ${index + 1} on`} checked={band.enabled} onChange={(enabled) => set({ enabled })} />
        <button
          type="button"
          aria-label={`Remove band ${index + 1}`}
          onClick={() => eqStore.removeBand(band.id)}
          className="rounded-full p-1.5 text-muted hover:text-text"
        >
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <NumberField label="Frequency" name={`Band ${index + 1} frequency`} unit="Hz" value={band.freq} min={LIMITS.freq.min} max={LIMITS.freq.max} digits={1} onCommit={(freq) => set({ freq })} />
        <NumberField
          label="Gain"
          name={`Band ${index + 1} gain`}
          unit="dB"
          value={band.gainDb}
          min={LIMITS.gainDb.min}
          max={LIMITS.gainDb.max}
          digits={1}
          disabled={!usesGain(band.type)}
          onCommit={(gainDb) => set({ gainDb })}
        />
        <NumberField label="Q" name={`Band ${index + 1} Q`} unit="" value={band.q} min={LIMITS.q.min} max={LIMITS.q.max} digits={2} onCommit={(q) => set({ q })} />
      </div>
    </li>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [skipped, setSkipped] = useState<string[] | null>(null);
  const id = useId();
  const submit = () => {
    const parsed = parseApo(text, newBandId);
    if (parsed.bands.length === 0 && !/preamp/i.test(text)) {
      setSkipped(parsed.skipped.length ? parsed.skipped : ["No filters found."]);
      return;
    }
    eqStore.setAdvanced(parsed.preampDb, parsed.bands);
    toast.show(`Imported ${parsed.bands.length} filter${parsed.bands.length === 1 ? "" : "s"}`);
    if (parsed.skipped.length) setSkipped(parsed.skipped);
    else onClose();
  };
  return (
    <Dialog title="Import filters" onClose={onClose}>
      <label htmlFor={id} className="mb-2 block text-sm text-muted">
        Paste Equalizer APO / Peace text, e.g. an AutoEQ headphone correction. It replaces the current bands.
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setSkipped(null);
        }}
        rows={7}
        spellCheck={false}
        placeholder={"Preamp: -6 dB\nFilter 1: ON PK Fc 100 Hz Gain 3 dB Q 1.41"}
        className="w-full rounded-lg border border-line bg-raised px-3 py-2 font-mono text-xs focus:border-brass focus:outline-none"
      />
      {skipped && (
        <div role="alert" className="mt-2 max-h-28 overflow-y-auto text-xs text-danger">
          <p>Not used:</p>
          <ul className="list-inside list-disc">
            {skipped.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={SECONDARY}>
          {skipped ? "Close" : "Cancel"}
        </button>
        <button type="button" onClick={submit} disabled={!text.trim()} className={PRIMARY}>
          Import
        </button>
      </div>
    </Dialog>
  );
}

function ExportDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => {
        toast.show("Copied");
        onClose();
      },
      () => toast.show("Couldn't copy: select the text and copy it"),
    );
  return (
    <Dialog title="Export filters" onClose={onClose}>
      <p className="mb-2 text-sm text-muted">Equalizer APO / Peace text: paste it into a config file or Peace's import.</p>
      <textarea
        readOnly
        value={text}
        rows={8}
        aria-label="Filters as text"
        onFocus={(e) => e.target.select()}
        className="w-full rounded-lg border border-line bg-raised px-3 py-2 font-mono text-xs focus:outline-none"
      />
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={SECONDARY}>
          Close
        </button>
        <button type="button" onClick={() => void copy()} className={PRIMARY}>
          Copy
        </button>
      </div>
    </Dialog>
  );
}

type Open = null | "import" | "export" | "save" | "delete";

/** Parametric bands, per channel, like Peace / Equalizer APO: type, frequency, gain and Q each. */
export function AdvancedEq({ eq }: { eq: EqState }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const peak = maxBoostDb(eq.bands, eq.preampDb);
  const full = eq.bands.length >= LIMITS.bands;

  const addBand = () => {
    const band: Band = { id: newBandId(), type: "peaking", freq: freeFrequency(eq.bands), gainDb: 0, q: 1.41, channel: "both", enabled: true };
    eqStore.setBands([...eq.bands, band].sort((a, b) => a.freq - b.freq));
    setSelected(band.id);
  };

  const presetOptions = [["", eq.presets.length ? "Load a preset…" : "No saved presets"] as const, ...eq.presets.map((p) => [p.name, p.name] as const)];

  return (
    <div className="space-y-5">
      <div className={`${buttonRow} items-center gap-2`}>
        <button type="button" onClick={addBand} disabled={full} className="flex items-center gap-1.5 rounded-full bg-brass px-3.5 py-1.5 text-sm font-semibold text-brass-ink disabled:opacity-50">
          <PlusIcon size={16} /> Add band
        </button>
        <SelectBox
          label="Load a preset"
          value=""
          options={presetOptions}
          disabled={eq.presets.length === 0}
          onChange={(name) => {
            const p = eq.presets.find((x) => x.name === name);
            if (!p) return;
            eqStore.setAdvanced(p.preampDb, p.bands);
            toast.show(`Loaded ${p.name}`);
          }}
        />
        <Chip onClick={() => setOpen("save")}>Save as preset</Chip>
        {eq.presets.length > 0 && <Chip onClick={() => setOpen("delete")}>Delete a preset</Chip>}
        <Chip onClick={() => setOpen("import")}>Import</Chip>
        <Chip onClick={() => setOpen("export")}>Export</Chip>
        <Chip
          onClick={() => {
            const bands = graphicBands(eq.gains)
              .filter((b) => b.gainDb !== 0)
              .map((b) => ({ ...b, id: newBandId() }));
            eqStore.setAdvanced(simplePreampDb(eq.gains), bands);
            toast.show("Copied the simple EQ's sliders");
          }}
        >
          Copy simple EQ
        </Chip>
        {eq.bands.length > 0 && <Chip onClick={() => eqStore.setAdvanced(0, [])}>Clear</Chip>}
      </div>

      <EqGraph
        bands={eq.bands}
        preampDb={eq.preampDb}
        range={RANGE}
        label="Equalizer curve: drag a band's point to move it"
        selectedId={selected}
        onSelect={setSelected}
        onDrag={(id, freq, gainDb) => eqStore.updateBand(id, { freq, gainDb })}
        dimmed={!eq.enabled}
      />

      <div className="rounded-xl border border-line px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="w-14 shrink-0 text-sm">Preamp</span>
          <input
            type="range"
            className="slider min-w-0 flex-1"
            aria-label="Preamp"
            min={LIMITS.preampDb.min}
            max={LIMITS.preampDb.max}
            step={0.5}
            value={eq.preampDb}
            style={{ "--fill": `${((eq.preampDb - LIMITS.preampDb.min) / (LIMITS.preampDb.max - LIMITS.preampDb.min)) * 100}%` } as React.CSSProperties}
            onChange={(e) => eqStore.setPreamp(Number(e.target.value))}
          />
          <span className="w-16 shrink-0 text-right text-sm tabular-nums">{`${eq.preampDb > 0 ? "+" : ""}${eq.preampDb.toFixed(1)} dB`}</span>
          <button type="button" onClick={eqStore.autoPreamp} className="rounded-full border border-line px-3 py-1 text-xs text-muted hover:text-text">
            Auto
          </button>
        </div>
        {peak > 0.05 && (
          <p className="mt-2 text-xs text-muted">
            Peaks reach +{peak.toFixed(1)} dB: the limiter holds them back. For a cleaner sound, lower the preamp (Auto).
          </p>
        )}
      </div>

      {eq.bands.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
          No bands yet. Add one, import an AutoEQ / Peace file, or copy the simple EQ to start from.
        </p>
      ) : (
        <ol className="space-y-2" aria-label="Bands">
          {eq.bands.map((b, i) => (
            <BandCard key={b.id} band={b} index={i} selected={b.id === selected} onSelect={() => setSelected(b.id)} />
          ))}
        </ol>
      )}
      {full && <p className="text-xs text-muted">{LIMITS.bands} bands is the most.</p>}

      {open === "import" && <ImportDialog onClose={() => setOpen(null)} />}
      {open === "export" && <ExportDialog text={toApo(eq.preampDb, eq.bands)} onClose={() => setOpen(null)} />}
      {open === "save" && (
        <PromptDialog
          title="Save as preset"
          label="Name"
          confirmLabel="Save"
          onSubmit={(name) => {
            eqStore.savePreset(name);
            toast.show(`Saved ${name}`);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "delete" && (
        <DeletePresetDialog presets={eq.presets.map((p) => p.name)} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function DeletePresetDialog({ presets, onClose }: { presets: string[]; onClose: () => void }) {
  const [name, setName] = useState(presets[0] ?? "");
  const [confirm, setConfirm] = useState(false);
  if (confirm) {
    return (
      <ConfirmDialog
        title="Delete preset?"
        message={`"${name}" will be deleted.`}
        confirmLabel="Delete"
        onConfirm={() => eqStore.deletePreset(name)}
        onClose={onClose}
      />
    );
  }
  return (
    <Dialog title="Delete a preset" onClose={onClose}>
      <SelectBox label="Preset" value={name} options={presets.map((p) => [p, p] as const)} onChange={setName} />
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={SECONDARY}>
          Cancel
        </button>
        <button type="button" onClick={() => setConfirm(true)} className={PRIMARY}>
          Delete
        </button>
      </div>
    </Dialog>
  );
}

function Chip({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-full border border-line px-3.5 py-1.5 text-sm text-muted hover:text-text">
      {children}
    </button>
  );
}
