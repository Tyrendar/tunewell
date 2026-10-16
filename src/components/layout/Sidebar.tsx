import { useNewReleaseCount } from "../../artists/followStore";
import { FOOTER_NAV, LIBRARY_NAV, PRIMARY_NAV, type NavItem, type ViewId } from "../../navigation";

interface SidebarProps {
  active: ViewId;
  onNavigate: (view: ViewId) => void;
}

/**
 * Left navigation. Full labels at lg+ widths; collapses to an icon rail
 * on narrow windows (labels remain available as accessible names/tooltips).
 */
export function Sidebar({ active, onNavigate }: SidebarProps) {
  const newReleases = useNewReleaseCount();
  const renderItem = (item: NavItem) => {
    const isActive = item.id === active;
    const Icon = item.icon;
    return (
      <li key={item.id}>
        <button
          type="button"
          onClick={() => onNavigate(item.id)}
          aria-current={isActive ? "page" : undefined}
          title={item.label}
          className={`group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors
            justify-center lg:justify-start
            ${isActive ? "bg-raised text-text" : "text-muted hover:bg-raised/60 hover:text-text"}`}
        >
          <span className={`relative ${isActive ? "text-brass" : ""}`}>
            <Icon size={20} />
            {item.id === "new" && newReleases > 0 && (
              <span aria-hidden="true" className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-brass lg:hidden" />
            )}
          </span>
          <span className="hidden lg:inline">{item.label}</span>
          {item.id === "new" && newReleases > 0 && (
            <span aria-label={`${newReleases} new`} className="ml-auto hidden rounded-full bg-brass px-2 py-0.5 text-xs font-semibold text-brass-ink lg:inline">
              {newReleases}
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <nav aria-label="Main" className="flex h-full w-16 flex-col border-r border-line bg-panel px-2 py-5 lg:w-60 lg:px-3">
      <div className="mb-8 flex items-center gap-2.5 px-2 lg:px-3">
        <Logo />
        <span className="hidden font-display text-lg font-semibold tracking-tight lg:inline">Tunewell</span>
      </div>

      <ul className="space-y-1">{PRIMARY_NAV.map(renderItem)}</ul>

      <h2 className="mb-2 mt-8 hidden px-3 text-xs font-medium text-muted lg:block">Your library</h2>
      <div className="mx-auto my-4 h-px w-6 bg-line lg:hidden" aria-hidden="true" />
      <ul className="space-y-1">{LIBRARY_NAV.map(renderItem)}</ul>

      <ul className="mt-auto space-y-1">{FOOTER_NAV.map(renderItem)}</ul>
    </nav>
  );
}

/** Brass well: concentric rings, a nod to both a record and a well. */
function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true" className="shrink-0">
      <circle cx="13" cy="13" r="12" fill="var(--color-brass)" />
      <circle cx="13" cy="13" r="8" fill="none" stroke="var(--color-brass-ink)" strokeWidth="1.4" opacity="0.55" />
      <circle cx="13" cy="13" r="4.5" fill="none" stroke="var(--color-brass-ink)" strokeWidth="1.4" opacity="0.55" />
      <circle cx="13" cy="13" r="1.6" fill="var(--color-brass-ink)" />
    </svg>
  );
}
