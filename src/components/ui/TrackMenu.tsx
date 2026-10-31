import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { platform } from "../../platform";
import { useBackToClose } from "../../platform/backHistory";

export interface MenuAction {
  label: string;
  onSelect: () => void;
}

interface TrackMenuProps {
  /** Screen position to open at (pointer or button corner). Phones open a bottom sheet instead. */
  at: { x: number; y: number };
  actions: MenuAction[];
  onClose: () => void;
  label: string;
  /** Phones: what the sheet is about (the song), shown at its top. */
  title?: string;
  subtitle?: string | null;
}

/**
 * The song menu. Desktop: a small popup; arrow keys move, Enter/click picks, Escape or a click
 * outside closes. Phones: a bottom sheet with finger-sized rows, closed by a tap outside or Back.
 */
export function TrackMenu(props: TrackMenuProps) {
  return platform.isTouch ? <TrackSheet {...props} /> : <TrackPopup {...props} />;
}

function TrackPopup({ at, actions, onClose, label }: TrackMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(at.x, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(at.y, window.innerHeight - height - 8)),
    });
    el.querySelector<HTMLButtonElement>("button")?.focus();
  }, [at]);

  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("wheel", onScroll, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("wheel", onScroll);
    };
  }, [onClose]);

  const onKeyDown = (e: KeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      buttons[(i + step + buttons.length) % buttons.length]?.focus();
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="fixed z-50 min-w-44 rounded-lg border border-line bg-raised p-1 shadow-2xl shadow-black/40"
      style={{ left: pos.x, top: pos.y }}
    >
      {actions.map((a) => (
        <button
          key={a.label}
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            a.onSelect();
          }}
          className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-line focus:bg-line focus:outline-none"
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}

/** A tap that ends this soon after opening is the one that opened it (a long press), not a tap outside. */
const OPENING_TAP_MS = 400;

function TrackSheet({ actions, onClose, label, title, subtitle }: TrackMenuProps) {
  const openedAt = useRef(performance.now());
  useBackToClose(true, onClose);

  // The keyboard (from a search field) would cover the sheet: put it away. The sheet sits at the
  // bottom, so the page resizing as the keyboard goes doesn't move it or close it.
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.blur();
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-black/50"
      onClick={() => {
        if (performance.now() - openedAt.current > OPENING_TAP_MS) onClose();
      }}
    >
      <div
        role="menu"
        aria-label={label}
        className="max-h-[85vh] overflow-y-auto overscroll-contain rounded-t-2xl bg-panel pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
        {title && (
          <div className="border-b border-line px-5 pb-3 pt-3">
            <p className="truncate font-medium">{title}</p>
            {subtitle && <p className="truncate text-sm text-muted">{subtitle}</p>}
          </div>
        )}
        <div className="py-1">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                a.onSelect();
              }}
              className="block min-h-12 w-full px-5 py-3 text-left text-base active:bg-raised"
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
