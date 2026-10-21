import { useMemo, useRef } from "react";
import { logFrequencies, responseDb, usesGain, type Band } from "../../audio/eq";

/**
 * The EQ's response: gain (dB) over frequency (20 Hz – 20 kHz, log scale), as the audio
 * engine plays it. With `onDrag`, each band has a point to drag: sideways moves its
 * frequency, up and down its gain (filters without a gain only move sideways).
 */

const W = 600;
const H = 220;
const PAD = { l: 34, r: 8, t: 10, b: 20 };
const LO = 20;
const HI = 20_000;
const SAMPLE_RATE = 48_000;
const POINTS = 160;
const FREQS = logFrequencies(POINTS, LO, HI);
const GRID_FREQS = [50, 100, 200, 500, 1000, 2000, 5000, 10_000];
const freqLabel = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f));

const xOf = (f: number) => PAD.l + ((Math.log(f / LO) / Math.log(HI / LO)) * (W - PAD.l - PAD.r));
const fOf = (x: number) => LO * Math.pow(HI / LO, (x - PAD.l) / (W - PAD.l - PAD.r));

interface EqGraphProps {
  bands: Band[];
  preampDb: number;
  /** The y axis goes from -range to +range dB. */
  range: number;
  label: string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onDrag?: (id: string, freq: number, gainDb: number) => void;
  dimmed?: boolean;
}

export function EqGraph({ bands, preampDb, range, label, selectedId, onSelect, onDrag, dimmed }: EqGraphProps) {
  const svg = useRef<SVGSVGElement>(null);
  const yOf = (db: number) => PAD.t + ((range - Math.max(-range, Math.min(range, db))) / (2 * range)) * (H - PAD.t - PAD.b);
  const dbOf = (y: number) => range - ((y - PAD.t) / (H - PAD.t - PAD.b)) * 2 * range;

  const split = bands.some((b) => b.enabled && b.channel !== "both");
  const curves = useMemo(() => {
    const path = (channel: "left" | "right") =>
      responseDb(bands, preampDb, FREQS, SAMPLE_RATE, channel)
        .map((db, i) => `${i === 0 ? "M" : "L"}${xOf(FREQS[i]).toFixed(1)},${yOf(db).toFixed(1)}`)
        .join("");
    return split ? { left: path("left"), right: path("right") } : { left: path("left"), right: null };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- yOf only depends on range
  }, [bands, preampDb, range, split]);

  const toSvg = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };

  const dbStep = range / 2;
  return (
    <svg
      ref={svg}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={label}
      className={`w-full select-none rounded-xl border border-line bg-panel ${dimmed ? "opacity-50" : ""}`}
      // A finger on the graph drags a point instead of scrolling the page (touch-action
      // only works on the outer element, not on the points inside).
      style={onDrag ? { touchAction: "none" } : undefined}
    >
      {GRID_FREQS.map((f) => (
        <g key={f}>
          <line x1={xOf(f)} x2={xOf(f)} y1={PAD.t} y2={H - PAD.b} className="stroke-line" strokeWidth={1} />
          <text x={xOf(f)} y={H - 6} textAnchor="middle" className="fill-muted text-[11px]">
            {freqLabel(f)}
          </text>
        </g>
      ))}
      {[-range, -dbStep, 0, dbStep, range].map((db) => (
        <g key={db}>
          <line
            x1={PAD.l}
            x2={W - PAD.r}
            y1={yOf(db)}
            y2={yOf(db)}
            className={db === 0 ? "stroke-muted" : "stroke-line"}
            strokeWidth={1}
            strokeDasharray={db === 0 ? "4 4" : undefined}
          />
          <text x={PAD.l - 5} y={yOf(db) + 4} textAnchor="end" className="fill-muted text-[11px]">
            {db > 0 ? `+${db}` : db}
          </text>
        </g>
      ))}
      <path d={curves.left} fill="none" className="stroke-brass" strokeWidth={2.5} strokeLinejoin="round" />
      {curves.right && <path d={curves.right} fill="none" className="stroke-text" strokeWidth={2} strokeDasharray="6 4" />}
      {split && (
        <text x={W - PAD.r - 4} y={PAD.t + 12} textAnchor="end" className="fill-muted text-[11px]">
          — left · - - right
        </text>
      )}
      {onDrag &&
        bands.map((b, i) => {
          const x = xOf(Math.min(HI, Math.max(LO, b.freq)));
          const y = yOf(usesGain(b.type) ? b.gainDb : 0);
          const selected = b.id === selectedId;
          return (
            <g
              key={b.id}
              role="button"
              aria-label={`Band ${i + 1}`}
              className="cursor-grab"
              onPointerDown={(e) => {
                e.preventDefault();
                (e.currentTarget as Element).setPointerCapture(e.pointerId);
                onSelect?.(b.id);
              }}
              onPointerMove={(e) => {
                if (!(e.currentTarget as Element).hasPointerCapture(e.pointerId)) return;
                const p = toSvg(e);
                const freq = Math.min(HI, Math.max(LO, fOf(p.x)));
                const gain = usesGain(b.type) ? Math.round(dbOf(p.y) * 10) / 10 : b.gainDb;
                onDrag(b.id, Math.round(freq), Math.max(-range, Math.min(range, gain)));
              }}
            >
              {/* A finger-sized target around the visible point. */}
              <circle cx={x} cy={y} r={26} fill="transparent" />
              <circle
                cx={x}
                cy={y}
                r={selected ? 13 : 11}
                className={b.enabled ? (selected ? "fill-brass stroke-text" : "fill-raised stroke-brass") : "fill-raised stroke-muted"}
                strokeWidth={2}
              />
              <text x={x} y={y + 4.5} textAnchor="middle" className={`pointer-events-none text-[13px] font-semibold ${selected ? "fill-brass-ink" : "fill-text"}`}>
                {i + 1}
              </text>
            </g>
          );
        })}
    </svg>
  );
}
