import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { errorMessage } from "../../lib/errors";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal dialog: Escape or a click outside closes it, Tab stays inside, and focus
 * returns to where it was when the dialog closes.
 */
export function Dialog({ title, onClose, children }: DialogProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>("input, " + FOCUSABLE);
    first?.focus();
    return () => previous?.focus?.({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab") {
      const items = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === items.length - 1 ? 0 : i + 1;
      e.preventDefault();
      items[next].focus();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center whitespace-normal bg-black/60 p-6"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        className="w-full max-w-sm rounded-2xl border border-line bg-panel p-6 shadow-2xl shadow-black/50"
      >
        <h2 id={titleId} className="mb-4 font-display text-xl font-semibold">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

export const PRIMARY =
  "rounded-full bg-brass px-5 py-2 text-sm font-semibold text-brass-ink disabled:opacity-50";
export const SECONDARY = "rounded-full px-4 py-2 text-sm text-muted hover:text-text";

interface PromptDialogProps {
  title: string;
  label: string;
  initialValue?: string;
  confirmLabel: string;
  /** May throw; the message is shown in the dialog. */
  onSubmit: (value: string) => Promise<void> | void;
  onClose: () => void;
}

/** A dialog asking for one line of text (e.g. a playlist name). */
export function PromptDialog({ title, label, initialValue = "", confirmLabel, onSubmit, onClose }: PromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) {
      setError("Please enter a name.");
      return;
    }
    setBusy(true);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <label htmlFor={inputId} className="mb-2 block text-sm text-muted">
          {label}
        </label>
        <input
          id={inputId}
          value={value}
          maxLength={100}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onFocus={(e) => e.target.select()}
          aria-invalid={error !== null}
          className="w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm focus:border-brass focus:outline-none"
        />
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={SECONDARY}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  /** "danger" (the default) for destructive actions; "normal" for a plain yes. */
  tone?: "danger" | "normal";
}

/** "Are you sure?": destructive actions, or a choice that needs a second look. */
export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onClose, tone = "danger" }: ConfirmDialogProps) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="text-sm text-muted">{message}</p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={SECONDARY}>
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onConfirm();
          }}
          className={tone === "danger" ? "rounded-full bg-danger px-5 py-2 text-sm font-semibold text-ink" : PRIMARY}
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
