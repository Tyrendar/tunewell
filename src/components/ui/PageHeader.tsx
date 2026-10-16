import type { ReactNode } from "react";
import { platform } from "../../platform";
import { buttonRow } from "./buttonRow";

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  if (platform.isTouch) {
    // Phones: actions under the title, in one row that scrolls sideways if they don't fit.
    return (
      <header className="mb-6 space-y-4">
        <h1 className="font-display text-4xl font-semibold tracking-tight">{title}</h1>
        {children && (
          <div className={`${buttonRow} items-center gap-2 [&_button]:whitespace-nowrap`}>
            {children}
          </div>
        )}
      </header>
    );
  }
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <h1 className="font-display text-4xl font-semibold tracking-tight lg:text-5xl">{title}</h1>
      {children}
    </header>
  );
}
