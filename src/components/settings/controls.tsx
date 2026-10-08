import { ChevronDownIcon } from "../ui/icons";

interface SelectBoxProps<T extends string | number> {
  value: T;
  options: readonly (readonly [T, string])[];
  disabled?: boolean;
  label?: string;
  onChange: (value: T) => void;
}

/** A dropdown with its own arrow, styled by the theme (native ones ignore app styling). */
export function SelectBox<T extends string | number>({ value, options, disabled, label, onChange }: SelectBoxProps<T>) {
  return (
    <span className="relative shrink-0">
      <select
        value={String(value)}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => {
          const picked = options.find(([v]) => String(v) === e.target.value);
          if (picked) onChange(picked[0]);
        }}
        className="appearance-none rounded-lg border border-line bg-raised py-1.5 pl-3 pr-8 text-sm text-text
          focus:border-brass focus:outline-none"
      >
        {options.map(([v, text]) => (
          <option key={String(v)} value={String(v)}>
            {text}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">
        <ChevronDownIcon size={14} />
      </span>
    </span>
  );
}

interface SwitchProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}

export function Switch({ label, checked, disabled, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40
        ${checked ? "bg-brass" : "bg-line"}`}
    >
      <span
        className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-text shadow transition-transform
          ${checked ? "translate-x-5" : "translate-x-0.5"}`}
      />
    </button>
  );
}

/** One labelled row in a settings card. */
export function SettingRow({ label, detail, children }: { label: string; detail?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 px-4 py-3">
      <div>
        <p className="text-sm">{label}</p>
        {detail && <p className="mt-0.5 text-xs text-muted">{detail}</p>}
      </div>
      {children}
    </div>
  );
}
