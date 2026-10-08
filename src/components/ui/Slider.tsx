import { useRef, useState } from "react";

interface SliderProps {
  value: number;
  max: number;
  step?: number;
  label: string;
  valueText?: string;
  disabled?: boolean;
  className?: string;
  /** Called with the new value. With commitOnRelease, only once the drag ends. */
  onChange: (value: number) => void;
  /**
   * For seek bars: while dragging, show the dragged position (reported through
   * onPreview) and call onChange once on release, instead of on every movement.
   * Keyboard changes still apply immediately.
   */
  commitOnRelease?: boolean;
  onPreview?: (value: number | null) => void;
  /** Shades the "available" part of the track (e.g. downloaded audio), in value units. */
  buffered?: number;
}

/** Native range input styled via the .slider class. */
export function Slider({
  value,
  max,
  step = 1,
  label,
  valueText,
  disabled,
  className = "",
  onChange,
  commitOnRelease = false,
  onPreview,
  buffered,
}: SliderProps) {
  const [dragValue, setDragValue] = useState<number | null>(null);
  const pointerDown = useRef(false);
  const pending = useRef<number | null>(null);
  // Latest callbacks for the window-level release listener.
  const callbacks = useRef({ onChange, onPreview });
  callbacks.current = { onChange, onPreview };

  const release = () => {
    pointerDown.current = false;
    if (pending.current !== null) callbacks.current.onChange(pending.current);
    pending.current = null;
    setDragValue(null);
    callbacks.current.onPreview?.(null);
  };

  const shown = dragValue ?? value;
  const percent = (v: number) => (max > 0 ? Math.min(100, Math.max(0, (v / max) * 100)) : 0);
  const fill = percent(shown);
  const available = buffered === undefined ? fill : Math.max(fill, percent(buffered));

  return (
    <input
      type="range"
      className={`slider ${className}`}
      min={0}
      max={max}
      step={step}
      value={shown}
      disabled={disabled}
      aria-label={label}
      aria-valuetext={valueText}
      style={{ ["--fill" as string]: `${fill}%`, ["--buffered" as string]: `${available}%` }}
      onPointerDown={() => {
        if (!commitOnRelease) return;
        pointerDown.current = true;
        // Release may happen outside the slider; listen on the window.
        window.addEventListener("pointerup", release, { once: true });
        window.addEventListener("pointercancel", release, { once: true });
      }}
      onChange={(e) => {
        const v = Number(e.target.value);
        if (commitOnRelease && pointerDown.current) {
          pending.current = v;
          setDragValue(v);
          onPreview?.(v);
        } else {
          onChange(v);
        }
      }}
    />
  );
}
