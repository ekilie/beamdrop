import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Check, CircleAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { cn } from "@/lib/utils";

/*
 * Log entries are untrusted (messages can contain user-supplied paths,
 * filenames, headers…). They are only ever rendered as React text children,
 * never as HTML.
 */
interface LogEntry {
  time: string;
  level: string;
  msg: string;
  source?: { function?: string; file?: string; line?: number };
  [key: string]: unknown;
}

interface LogsResponse {
  logs: LogEntry[];
  total: number;
  returned: number;
  hasMore: boolean;
  logPath: string;
}

type Level = "all" | "debug" | "info" | "warn" | "error";

const LEVELS: { id: Level; label: string }[] = [
  { id: "all", label: "All levels" },
  { id: "error", label: "Errors" },
  { id: "warn", label: "Warnings" },
  { id: "info", label: "Info" },
  { id: "debug", label: "Debug" },
];

const LEVEL_BADGE: Record<string, BadgeProps["variant"]> = {
  ERROR: "destructive",
  WARN: "warning",
  WARNING: "warning",
  INFO: "info",
  DEBUG: "outline",
};

const PAGE_SIZE = 200;
const LIVE_INTERVAL = 3000;

function LevelBadge({ level }: { level: string }) {
  const lvl = (level || "info").toUpperCase();
  return (
    <Badge variant={LEVEL_BADGE[lvl] ?? "outline"} className="w-14 justify-center">
      {lvl === "WARNING" ? "WARN" : lvl}
    </Badge>
  );
}

function formatTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const base = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return `${base}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

function formatDay(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function sourceLabel(entry: LogEntry): string | null {
  const file = entry.source?.file;
  if (!file) return null;
  const base = file.split("/").pop() ?? file;
  return entry.source?.line ? `${base}:${entry.source.line}` : base;
}

/** Everything except the standard slog fields. */
function extraAttrs(entry: LogEntry): Record<string, unknown> {
  const skip = new Set(["time", "level", "msg", "source"]);
  return Object.fromEntries(Object.entries(entry).filter(([k]) => !skip.has(k)));
}

/* ------------------------------------------------------------------ */
/* Detail panel                                                        */
/* ------------------------------------------------------------------ */

function LogDetail({ entry, onClose }: { entry: LogEntry | null; onClose: () => void }) {
  const json = useMemo(() => (entry ? JSON.stringify(entry, null, 2) : ""), [entry]);
  const extras = entry ? extraAttrs(entry) : {};
  const hasExtras = Object.keys(extras).length > 0;

  return (
    <Sheet open={entry !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg">
        {entry && (
          <>
            <SheetHeader className="border-b border-border px-5 py-4">
              <div className="flex items-center gap-2">
                <LevelBadge level={entry.level} />
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {formatDay(entry.time)} {formatTime(entry.time)}
                </span>
              </div>
              <SheetTitle className="text-base">Log entry</SheetTitle>
              <SheetDescription className="sr-only">Full details of the selected log entry</SheetDescription>
            </SheetHeader>

            <div className="flex-1 space-y-5 px-5 py-4">
              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold text-foreground">Message</h3>
                <p className="whitespace-pre-wrap break-words rounded-md bg-sunken p-3 font-mono text-sm text-foreground">
                  {entry.msg || "(empty)"}
                </p>
              </section>

              <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Time</dt>
                <dd className="break-all font-mono text-xs leading-5 tabular-nums">{entry.time}</dd>
                {entry.source?.file && (
                  <>
                    <dt className="text-muted-foreground">Source</dt>
                    <dd className="break-all font-mono text-xs leading-5">
                      {entry.source.file}
                      {entry.source.line ? `:${entry.source.line}` : ""}
                    </dd>
                  </>
                )}
                {entry.source?.function && (
                  <>
                    <dt className="text-muted-foreground">Function</dt>
                    <dd className="break-all font-mono text-xs leading-5">{entry.source.function}</dd>
                  </>
                )}
                {hasExtras &&
                  Object.entries(extras).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="truncate font-mono text-xs leading-5 text-muted-foreground" title={k}>
                        {k}
                      </dt>
                      <dd className="break-all font-mono text-xs leading-5">
                        {typeof v === "string" ? v : JSON.stringify(v)}
                      </dd>
                    </div>
                  ))}
              </dl>

              <section className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground">Raw JSON</h3>
                  <CopyConfirmButton value={json} label="Copy JSON" variant="ghost" size="sm" />
                </div>
                <pre className="scrollbar-thin max-h-96 overflow-auto rounded-md bg-sunken p-3 font-mono text-xs leading-5 text-foreground">
                  {json}
                </pre>
              </section>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function LogsPage() {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [logPath, setLogPath] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level>("all");
  const [live, setLive] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<LogEntry | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);

  // Debounce the search box into the query.
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);

  const fetchLogs = useCallback(
    async (quiet = false) => {
      const id = ++reqId.current;
      if (!quiet) setLoading(true);
      try {
        const params = new URLSearchParams({ limit: String(limit) });
        if (level !== "all") params.set("level", level);
        if (query) params.set("search", query);
        const res = await fetch(`/api/logs?${params}`);
        if (!res.ok) throw new Error(`The server answered ${res.status}`);
        const data: LogsResponse = await res.json();
        if (id !== reqId.current) return;
        setLogs(Array.isArray(data.logs) ? data.logs : []);
        setTotal(data.total ?? 0);
        setHasMore(Boolean(data.hasMore));
        setLogPath(data.logPath ?? "");
        setError(null);
      } catch (err) {
        if (id !== reqId.current) return;
        setError(err instanceof Error ? err.message : "Couldn't load logs");
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    },
    [limit, level, query],
  );

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  // Live tail: quiet refetch while the tab is visible.
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") fetchLogs(true);
    }, LIVE_INTERVAL);
    return () => window.clearInterval(id);
  }, [live, fetchLogs]);

  // "/" focuses the filter box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `beamdrop-logs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filtersActive = level !== "all";
  const clearFilters = () => {
    setLevel("all");
    setSearch("");
  };

  // Rows with a day divider whenever the date changes.
  const rows = useMemo(() => {
    const out: ({ kind: "day"; label: string; key: string } | { kind: "entry"; entry: LogEntry; key: string })[] = [];
    let lastDay = "";
    logs.forEach((entry, i) => {
      const day = formatDay(entry.time);
      if (day !== lastDay) {
        out.push({ kind: "day", label: day, key: `d${i}` });
        lastDay = day;
      }
      out.push({ kind: "entry", entry, key: `e${i}` });
    });
    return out;
  }, [logs]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 animate-fade-in sm:px-6 sm:py-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Logs</h1>
          <p className="mt-1 truncate text-sm text-muted-foreground">
            <span className="font-mono tabular-nums text-foreground">{total.toLocaleString()}</span> entries
            {logPath && (
              <>
                {" "}
                in <span className="font-mono text-xs">{logPath}</span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1 md:w-64 md:flex-none">
            <span className="pointer-events-none absolute left-2.5 top-1/2 flex -translate-y-1/2 text-muted-foreground">
              <ActionIcon.search size={16} />
            </span>
            <Input
              ref={searchRef}
              type="search"
              aria-label="Search logs"
              placeholder="Search messages"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 pr-8"
            />
            <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-sm border border-border px-1 font-mono text-2xs text-muted-foreground sm:block">
              /
            </kbd>
          </div>

          <Popover>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <AnimateIcon animateOnHover asChild>
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label={filtersActive ? "Filters (1 active)" : "Filters"}
                      className="relative"
                    >
                      <ActionIcon.filter size={16} />
                      {filtersActive && (
                        <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" aria-hidden="true" />
                      )}
                    </Button>
                  </AnimateIcon>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent>Filters</TooltipContent>
            </Tooltip>
            <PopoverContent align="end" className="w-60 p-2">
              <p className="eyebrow px-2 pb-1.5 pt-1">Level</p>
              <div role="radiogroup" aria-label="Level" className="flex flex-col">
                {LEVELS.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    role="radio"
                    aria-checked={level === l.id}
                    onClick={() => setLevel(l.id)}
                    className="flex h-8 items-center justify-between rounded-md px-2 text-sm transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex items-center gap-2">
                      {l.id === "all" ? (
                        <span className="w-14" />
                      ) : (
                        <LevelBadge level={l.id} />
                      )}
                      {l.label}
                    </span>
                    {level === l.id && <Check className="size-4 text-primary" strokeWidth={1.75} />}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-center justify-between border-t border-border px-2 pb-1 pt-3">
                <Label htmlFor="logs-live" className="text-sm font-normal">
                  Live tail
                </Label>
                <Switch id="logs-live" checked={live} onCheckedChange={setLive} />
              </div>
            </PopoverContent>
          </Popover>

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="More actions">
                    <ActionIcon.more size={16} />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>More actions</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => fetchLogs()}>
                <ActionIcon.refresh size={16} />
                Refresh
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleExport} disabled={logs.length === 0}>
                <ActionIcon.download size={16} />
                Download as JSON
              </DropdownMenuItem>
              {(filtersActive || search) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={clearFilters}>
                    <ActionIcon.close size={16} />
                    Clear filters
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {live && (
        <p className="-mt-1 flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
          <span className="inline-block size-1.5 rounded-full bg-success animate-pulse-dot" aria-hidden="true" />
          Live tail on. Refreshing every {LIVE_INTERVAL / 1000} seconds.
        </p>
      )}

      <div className="overflow-hidden rounded-lg border border-border bg-card shadow-subtle">
        {error && (
          <div role="alert" className="flex items-center justify-between gap-3 border-b border-border bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
            <span className="flex items-center gap-2">
              <CircleAlert className="size-4" strokeWidth={1.75} aria-hidden="true" />
              Couldn't load logs. {error}
            </span>
            <Button variant="ghost" size="sm" onClick={() => fetchLogs()}>
              Retry
            </Button>
          </div>
        )}

        <div className="scrollbar-thin max-h-[calc(100vh-15rem)] overflow-auto">
          <table className="w-full table-fixed border-collapse text-sm">
            <colgroup>
              <col className="w-28" />
              <col className="w-20" />
              <col className="hidden w-40 lg:table-column" />
              <col />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="border-b border-border">
                <th className="eyebrow h-9 px-3 text-left font-medium">Time</th>
                <th className="eyebrow h-9 px-3 text-left font-medium">Level</th>
                <th className="eyebrow hidden h-9 px-3 text-left font-medium lg:table-cell">Source</th>
                <th className="eyebrow h-9 px-3 text-left font-medium">Message</th>
              </tr>
            </thead>
            <tbody>
              {loading && logs.length === 0
                ? Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i} className="h-9 border-b border-border last:border-0">
                      <td className="px-3"><Skeleton className="h-3.5 w-20" /></td>
                      <td className="px-3"><Skeleton className="h-4 w-12" /></td>
                      <td className="hidden px-3 lg:table-cell"><Skeleton className="h-3.5 w-24" /></td>
                      <td className="px-3"><Skeleton className="h-3.5 w-3/4" /></td>
                    </tr>
                  ))
                : rows.map((row) =>
                    row.kind === "day" ? (
                      <tr key={row.key} className="border-b border-border bg-sunken/60">
                        <td colSpan={4} className="eyebrow h-7 px-3">
                          {row.label}
                        </td>
                      </tr>
                    ) : (
                      <tr
                        key={row.key}
                        tabIndex={0}
                        onClick={() => setSelected(row.entry)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelected(row.entry);
                          }
                        }}
                        aria-label={`${row.entry.level} at ${formatTime(row.entry.time)}: ${row.entry.msg}`}
                        className={cn(
                          "h-9 cursor-pointer border-b border-border transition-colors duration-100 last:border-0 hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
                          selected === row.entry && "bg-primary-soft/70",
                        )}
                      >
                        <td className="whitespace-nowrap px-3 font-mono text-xs tabular-nums text-muted-foreground" title={row.entry.time}>
                          {formatTime(row.entry.time)}
                        </td>
                        <td className="px-3">
                          <LevelBadge level={row.entry.level} />
                        </td>
                        <td className="hidden truncate px-3 font-mono text-xs text-muted-foreground lg:table-cell" title={row.entry.source?.file}>
                          {sourceLabel(row.entry) ?? "–"}
                        </td>
                        <td className="truncate px-3 font-mono text-xs text-foreground">{row.entry.msg}</td>
                      </tr>
                    ),
                  )}
            </tbody>
          </table>

          {!loading && !error && logs.length === 0 && (
            <div className="dot-grid flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
              <PlaceIcon.logs size={24} className="text-muted-foreground" />
              <p className="text-sm text-foreground">
                {query || filtersActive ? "No entries match these filters." : "No log entries yet."}
              </p>
              {(query || filtersActive) && (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </div>
          )}
        </div>

        {logs.length > 0 && (
          <div className="flex items-center justify-between gap-3 border-t border-border bg-sunken/60 px-3 py-1.5">
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {logs.length.toLocaleString()} of {total.toLocaleString()}
            </span>
            {hasMore && (
              <Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + PAGE_SIZE)} disabled={loading}>
                Load more
              </Button>
            )}
          </div>
        )}
      </div>

      <LogDetail entry={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

export default LogsPage;
