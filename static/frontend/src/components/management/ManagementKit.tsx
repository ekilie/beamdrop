/**
 * Shared building blocks for the collection-management pages (shares, API
 * keys, webhooks) so the three feel like one product. See DESIGN.md
 * "UX patterns: progressive disclosure".
 */
import type { ComponentType, ReactNode } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ActionIcon, StatusIcon } from "@/components/icons/actions";
import { cn } from "@/lib/utils";

/** Row actions stay hidden until the row is hovered or focused (always visible on touch). */
export const ROW_ACTIONS_CLASS =
  "flex items-center justify-end gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 touch-visible";

/** Clickable table row: opens the detail panel on click / Enter / Space. */
export const CLICKABLE_ROW_CLASS =
  "group cursor-pointer focus-visible:bg-accent/60 focus-visible:outline-none";

export function rowKeyHandler(open: () => void, remove?: () => void) {
  return (e: React.KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    } else if (remove && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      remove();
    }
  };
}

/* ------------------------------------------------------------------ */
/* Header                                                              */
/* ------------------------------------------------------------------ */

interface PageHeaderProps {
  icon: ComponentType<{ size?: number; className?: string }>;
  title: string;
  description: string;
  /** The single primary (copper) action for the view. */
  primary?: ReactNode;
  /** Items for the overflow menu (DropdownMenuItem elements). */
  overflow?: ReactNode;
  meta?: ReactNode;
}

export function PageHeader({ icon: Icon, title, description, primary, overflow, meta }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <Icon size={20} className="shrink-0 text-muted-foreground" />
          <h1 className="font-display text-2xl font-semibold text-foreground">{title}</h1>
          {meta}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {primary}
        {overflow && <OverflowMenu label={`More ${title.toLowerCase()} actions`}>{overflow}</OverflowMenu>}
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* Overflow ("more") menu                                              */
/* ------------------------------------------------------------------ */

interface OverflowMenuProps {
  label: string;
  children: ReactNode;
  size?: "icon" | "icon-sm";
  align?: "start" | "end";
  className?: string;
}

export function OverflowMenu({ label, children, size = "icon", align = "end", className }: OverflowMenuProps) {
  return (
    <DropdownMenu modal={false}>
      <AnimateIcon animateOnHover asChild>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            title={label}
            className={className}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <ActionIcon.more size={16} />
          </Button>
        </DropdownMenuTrigger>
      </AnimateIcon>
      <DropdownMenuContent align={align} className="min-w-44" onClick={(e) => e.stopPropagation()}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Small ghost icon button used inline in rows / panels. */
export function IconAction({
  label,
  icon: Icon,
  onClick,
  className,
}: {
  label: string;
  icon: ComponentType<{ size?: number }>;
  onClick: () => void;
  className?: string;
}) {
  return (
    <AnimateIcon animateOnHover asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        title={label}
        className={className}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        <Icon size={16} />
      </Button>
    </AnimateIcon>
  );
}

export const DESTRUCTIVE_ITEM_CLASS = "text-destructive focus:bg-destructive/10 focus:text-destructive";

/* ------------------------------------------------------------------ */
/* Loading / empty / error                                             */
/* ------------------------------------------------------------------ */

export function SkeletonRows({ columns, rows = 4 }: { columns: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <TableRow key={r} className="hover:bg-transparent" aria-hidden>
          {Array.from({ length: columns }).map((__, c) => (
            <TableCell key={c}>
              <Skeleton className={cn("h-4", c === 0 ? "w-40" : c === columns - 1 ? "ml-auto w-8" : "w-20")} />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

export function EmptyPanel({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: ComponentType<{ size?: number; className?: string }>;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="dot-grid grid place-items-center rounded-lg border border-dashed border-border-strong px-6 py-16 text-center">
      <div className="flex max-w-sm flex-col items-center gap-3">
        <span className="grid size-10 place-items-center rounded-md border border-border bg-card text-muted-foreground shadow-subtle">
          <Icon size={20} />
        </span>
        <div>
          <p className="font-medium text-foreground">{title}</p>
          <p className="mt-1 text-sm text-muted-foreground">{body}</p>
        </div>
        {action}
      </div>
    </div>
  );
}

/**
 * Load failure shown in place of the content. `message` says what failed,
 * `description` why and what to do (usually `describeError(error)`).
 */
export function InlineError({
  message,
  description,
  onRetry,
  retrying = false,
}: {
  message: string;
  description?: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <span className="flex min-w-0 items-start gap-2">
        <StatusIcon.error size={16} className="mt-0.5 shrink-0" />
        <span className="min-w-0">
          <span className="block">{message}</span>
          {description && <span className="mt-0.5 block text-foreground/80">{description}</span>}
        </span>
      </span>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying} className="shrink-0">
        <ActionIcon.refresh size={14} />
        {retrying ? "Retrying…" : "Try again"}
      </Button>
    </div>
  );
}

/** Field-level error under an input; pair with `aria-invalid` and `aria-describedby`. */
export function FieldError({ id, children }: { id?: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {children}
    </p>
  );
}

/** Warning callout (secret shown once, password hints, …). */
export function WarningCallout({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="note" className="flex gap-3 rounded-md border border-warning/30 bg-warning/10 p-3">
      <StatusIcon.error size={16} className="mt-0.5 shrink-0 text-warning" />
      <div className="text-sm">
        <p className="font-medium text-foreground">{title}</p>
        {children && <div className="mt-0.5 text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Detail panel                                                        */
/* ------------------------------------------------------------------ */

export const SHEET_CLASS = "flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-md";

export function DetailList({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-border rounded-md border border-border">{children}</dl>;
}

export function DetailRow({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 px-3 py-2.5">
      <dt className="eyebrow shrink-0 pt-0.5">{label}</dt>
      <dd className={cn("min-w-0 text-right text-sm text-foreground", mono && "break-all font-mono text-xs")}>
        {children}
      </dd>
    </div>
  );
}

export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <p className="eyebrow">{children}</p>
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

export type Status = "active" | "expiring" | "expired" | "disabled";

const DAY_MS = 24 * 60 * 60 * 1000;

export function expiryStatus(expiresAt?: string | null): Status {
  if (!expiresAt) return "active";
  const t = new Date(expiresAt).getTime();
  if (Number.isNaN(t)) return "active";
  const diff = t - Date.now();
  if (diff <= 0) return "expired";
  if (diff < DAY_MS) return "expiring";
  return "active";
}

export function StatusBadge({ status }: { status: Status }) {
  switch (status) {
    case "expiring":
      return <Badge variant="warning">Expiring</Badge>;
    case "expired":
      return <Badge variant="destructive">Expired</Badge>;
    case "disabled":
      return <Badge variant="destructive">Disabled</Badge>;
    default:
      return <Badge variant="success">Active</Badge>;
  }
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** "in 3d 4h", "5m ago" etc. */
export function formatRelative(value?: string | null): string {
  if (!value) return "—";
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return "—";
  const diff = t - Date.now();
  const abs = Math.abs(diff);
  const mins = Math.floor(abs / 60000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  let s: string;
  if (days > 0) s = hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
  else if (hours > 0) s = `${hours}h`;
  else if (mins > 0) s = `${mins}m`;
  else s = "<1m";
  return diff >= 0 ? `in ${s}` : `${s} ago`;
}

/** Open a URL in a new tab without giving it a handle on this window. */
export function openExternal(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

/* ------------------------------------------------------------------ */
/* QR                                                                  */
/* ------------------------------------------------------------------ */

// Fixed dark-on-light colours: scanners need contrast regardless of theme.
const QR_INK = "hsl(24 18% 11%)";
const QR_PAPER = "hsl(40 30% 99%)";

export function QrCodeBlock({ value, size = 184 }: { value: string; size?: number }) {
  return (
    <div className="inline-block rounded-md border border-border p-3" style={{ background: QR_PAPER }}>
      <QRCodeSVG value={value} size={size} level="M" fgColor={QR_INK} bgColor={QR_PAPER} />
    </div>
  );
}
