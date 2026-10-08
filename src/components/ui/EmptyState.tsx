import type { ComponentType, ReactNode } from "react";

interface EmptyStateProps {
  icon: ComponentType<{ size?: number }>;
  title: string;
  children: ReactNode;
  /** Optional button(s), e.g. "Try again". */
  action?: ReactNode;
}

/** Centered message for views with nothing to show yet. Says what to do next. */
export function EmptyState({ icon: Icon, title, children, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line px-6 py-16 text-center">
      <div className="mb-4 text-muted">
        <Icon size={32} />
      </div>
      <h2 className="font-display text-xl font-medium">{title}</h2>
      <p className="mt-2 max-w-sm text-sm text-muted">{children}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
