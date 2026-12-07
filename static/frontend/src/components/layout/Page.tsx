/**
 * The one frame every app screen sits in, so content always starts the same
 * distance from the sidebar (24px on desktop, 16px on phones) and never floats
 * in a centred column. Reading screens (settings, MCP) cap their line length
 * but stay left-aligned with everything else.
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Page({
  children,
  width = "full",
  className,
}: {
  children: ReactNode;
  /** "reading" caps the width for prose and settings; tables use "full". */
  width?: "full" | "reading";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex w-full flex-col gap-6 px-4 py-5 animate-fade-in sm:px-6 sm:py-6",
        width === "reading" && "max-w-[56rem]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Title row of a screen: h1 and one sentence on the left, the screen's
 * controls on the right, aligned to the title rather than floating.
 */
export function PageHeader({
  title,
  description,
  meta,
  actions,
}: {
  title: string;
  description?: ReactNode;
  /** Small inline status next to the title (count, badge). */
  meta?: ReactNode;
  /** Primary action, filters and overflow menu, in that order. */
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <h1 className="font-display text-2xl font-semibold text-foreground">{title}</h1>
          {meta}
        </div>
        {description && (
          <p className="mt-1 max-w-[68ch] text-sm text-muted-foreground [text-wrap:pretty]">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
