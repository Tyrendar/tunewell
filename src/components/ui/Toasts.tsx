import { toast, useToasts } from "../../lib/toasts";

export function Toasts() {
  const items = useToasts();
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-28 z-40 flex flex-col items-center gap-2">
      {items.map((t) => (
        <div
          key={t.id}
          role={t.tone === "error" ? "alert" : "status"}
          onClick={() => toast.dismiss(t.id)}
          className={`pointer-events-auto rounded-full px-5 py-2.5 text-sm font-medium shadow-xl shadow-black/40
            ${t.tone === "error" ? "bg-danger text-ink" : "bg-text text-ink"}`}
        >
          {t.message}
          {t.action && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toast.dismiss(t.id);
                t.action!.onSelect();
              }}
              className="-my-2.5 -mr-3 ml-2 min-h-11 px-3 font-semibold underline"
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
