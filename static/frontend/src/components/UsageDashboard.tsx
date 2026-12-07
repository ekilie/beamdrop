import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Page, PageHeader } from "@/components/layout/Page";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { describeError } from "@/lib/notify";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

interface SystemStats {
  memory: { total: number; available: number; used: number; percent: number };
  disk: { total: number; free: number; used: number; percent: number };
  cpu: { cores: number; goroutines: number };
}

interface StorageUsage {
  usedBytes: number;
  totalBytes: number;
  freeBytes: number;
  allocatedBytes: number;
  availableBytes: number;
  usagePercent: number;
}

interface UsageStats {
  downloads: number;
  uploads: number;
  requests: number;
  bytesUploaded: number;
  bytesDownloaded: number;
  startTime: string;
  storage?: StorageUsage;
  system?: SystemStats;
}

/** One snapshot of the server's cumulative counters. */
interface Sample {
  t: number;
  requests: number;
  downloads: number;
  uploads: number;
  bytesUp: number;
  bytesDown: number;
}

type Period = "15m" | "1h" | "24h";

const PERIODS: { id: Period; label: string; ms: number; words: string }[] = [
  { id: "15m", label: "Last 15 minutes", ms: 15 * 60_000, words: "15 minutes" },
  { id: "1h", label: "Last hour", ms: 60 * 60_000, words: "hour" },
  { id: "24h", label: "Last 24 hours", ms: 24 * 60 * 60_000, words: "24 hours" },
];

/*
 * The stats socket only reports cumulative counters (once a minute), so the
 * dashboard keeps its own rolling history in localStorage. It is reset when
 * the server restarts (different startTime), because the counters reset too.
 */
const HISTORY_KEY = "beamdrop.usage.history.v1";
const HISTORY_MAX_AGE = 24 * 60 * 60_000;
/** A gap longer than this between samples breaks the line instead of bridging it. */
const GAP_MS = 5 * 60_000;

interface StoredHistory {
  startTime: string;
  samples: Sample[];
}

function loadHistory(startTime: string): Sample[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredHistory;
    if (parsed.startTime !== startTime || !Array.isArray(parsed.samples)) return [];
    const cutoff = Date.now() - HISTORY_MAX_AGE;
    return parsed.samples.filter((s) => typeof s?.t === "number" && s.t >= cutoff);
  } catch {
    // Unreadable or blocked storage: start a fresh history from live samples.
    return [];
  }
}

function saveHistory(startTime: string, samples: Sample[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify({ startTime, samples }));
  } catch {
    // storage full or unavailable: history just won't survive a reload
  }
}

function toSample(s: UsageStats, t: number): Sample {
  return {
    t,
    requests: s.requests ?? 0,
    downloads: s.downloads ?? 0,
    uploads: s.uploads ?? 0,
    bytesUp: s.bytesUploaded ?? 0,
    bytesDown: s.bytesDownloaded ?? 0,
  };
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

const intFmt = new Intl.NumberFormat();

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let size = bytes;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatRate(n: number): string {
  if (n >= 100) return intFmt.format(Math.round(n));
  if (n >= 10) return n.toFixed(1);
  return n.toFixed(n === 0 ? 0 : 2);
}

function formatUptime(startTime: string): string {
  const diff = Date.now() - new Date(startTime).getTime();
  const minutes = Math.max(0, Math.floor(diff / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

function formatClock(t: number, withSeconds = false): string {
  return new Date(t).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
  });
}

/* ------------------------------------------------------------------ */
/* Stat tile                                                           */
/* ------------------------------------------------------------------ */

function StatTile({
  label,
  value,
  delta,
  periodWords,
}: {
  label: string;
  value: string | null;
  delta: string | null;
  periodWords: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      {value === null ? (
        <Skeleton className="mt-2 h-8 w-24" />
      ) : (
        <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-foreground">
          {value}
        </p>
      )}
      {delta !== null && (
        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
          <span className="text-foreground">{delta}</span> in the last {periodWords}
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Line chart (hand-rolled SVG, token colours)                         */
/* ------------------------------------------------------------------ */

interface Series {
  id: string;
  label: string;
  /** CSS colour, always a token: `hsl(var(--primary))`. */
  color: string;
  dashed?: boolean;
  values: (number | null)[];
}

interface ChartProps {
  title: string;
  description: string;
  times: number[];
  series: Series[];
  domain: [number, number];
  format: (n: number) => string;
  emptyHint: string;
  /** Smallest y-axis maximum, so near-zero data doesn't produce duplicate tick labels. */
  minMax?: number;
}

const CHART_H = 200;
const PAD = { top: 12, right: 12, bottom: 24, left: 52 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function LineChart({ title, description, times, series, domain, format, emptyHint, minMax = 1 }: ChartProps) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const svgW = Math.max(0, width - 16);
  const plotW = Math.max(0, svgW - PAD.left - PAD.right);
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const [t0, t1] = domain;

  const maxVal = niceMax(
    Math.max(minMax, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null))),
  );
  const x = (t: number) => PAD.left + ((t - t0) / (t1 - t0)) * plotW;
  const y = (v: number) => PAD.top + plotH - (v / maxVal) * plotH;
  const yTicks = [0, maxVal / 2, maxVal];

  const pointCount = series[0]?.values.filter((v) => v !== null).length ?? 0;
  const hasData = pointCount >= 1;

  // Split each series into segments at gaps so we don't draw lines across downtime.
  const paths = series.map((s) => {
    const segs: string[] = [];
    let cur: string[] = [];
    let prevT: number | null = null;
    s.values.forEach((v, i) => {
      const t = times[i];
      if (v === null || (prevT !== null && t - prevT > GAP_MS)) {
        if (cur.length) segs.push(cur.join(" "));
        cur = [];
      }
      if (v !== null) cur.push(`${cur.length ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`);
      prevT = v === null ? null : t;
    });
    if (cur.length) segs.push(cur.join(" "));
    return segs;
  });

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    if (!times.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left + PAD.left;
    let best = -1;
    let bestDist = Infinity;
    times.forEach((t, i) => {
      if (series.every((s) => s.values[i] === null)) return;
      const d = Math.abs(x(t) - px);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    setHover(best >= 0 && bestDist < 40 ? best : null);
  };

  const latest = series.map((s) => {
    for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] !== null) return s.values[i] as number;
    return null;
  });
  const summary = series
    .map((s, i) => `${s.label}: latest ${latest[i] === null ? "no data" : format(latest[i] as number)}`)
    .join("; ");

  const hoverX = hover !== null ? x(times[hover]) : 0;
  const tooltipLeft = 8 + Math.min(Math.max(hoverX, 80), Math.max(80, svgW - 80));

  return (
    <section className="rounded-lg border border-border bg-card shadow-subtle">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-4">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {series.length > 1 && (
          <ul className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Legend">
            {series.map((s) => (
              <li key={s.id} className="flex items-center gap-1.5">
                <svg width="16" height="8" aria-hidden="true">
                  <line
                    x1="0"
                    y1="4"
                    x2="16"
                    y2="4"
                    stroke={s.color}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={s.dashed ? "4 3" : undefined}
                  />
                </svg>
                {s.label}
              </li>
            ))}
          </ul>
        )}
      </header>

      <div ref={wrapRef} className="relative px-2 pb-3 pt-2">
        {width > 0 && (
          <svg
            width={svgW}
            height={CHART_H}
            role="img"
            aria-label={`${title}. ${summary}.`}
            className="block overflow-visible"
          >
            {/* Plot well */}
            <rect
              x={PAD.left}
              y={PAD.top}
              width={plotW}
              height={plotH}
              rx={6}
              fill="hsl(var(--surface-sunken))"
            />
            {yTicks.map((v) => (
              <g key={v}>
                <line
                  x1={PAD.left}
                  x2={PAD.left + plotW}
                  y1={y(v)}
                  y2={y(v)}
                  stroke="hsl(var(--border))"
                  strokeWidth={1}
                />
                <text
                  x={PAD.left - 8}
                  y={y(v)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-muted-foreground font-mono text-2xs tabular-nums"
                >
                  {format(v)}
                </text>
              </g>
            ))}
            {[t0, (t0 + t1) / 2, t1].map((t, i) => (
              <text
                key={i}
                x={i === 2 ? PAD.left + plotW : x(t)}
                y={CHART_H - 6}
                textAnchor={i === 0 ? "start" : i === 1 ? "middle" : "end"}
                className="fill-muted-foreground font-mono text-2xs tabular-nums"
              >
                {i === 2 ? "now" : formatClock(t)}
              </text>
            ))}

            <g>
              {/* Area under a single series only, so overlaps never muddy colours */}
              {series.length === 1 &&
                paths[0].map((d, i) => {
                  const pts = d.split(" ");
                  const first = pts[0].slice(1).split(",")[0];
                  const last = pts[pts.length - 1].slice(1).split(",")[0];
                  return (
                    <path
                      key={`a${i}`}
                      d={`${d} L${last},${y(0)} L${first},${y(0)} Z`}
                      fill={series[0].color}
                      fillOpacity={0.1}
                    />
                  );
                })}
              {series.map((s, si) =>
                paths[si].map((d, i) =>
                  d.includes("L") ? (
                    <path
                      key={`${s.id}${i}`}
                      d={d}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      strokeDasharray={s.dashed ? "5 4" : undefined}
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : (
                    <circle
                      key={`${s.id}${i}`}
                      cx={Number(d.slice(1).split(",")[0])}
                      cy={Number(d.slice(1).split(",")[1])}
                      r={3}
                      fill={s.color}
                    />
                  ),
                ),
              )}

              {hover !== null && (
                <g pointerEvents="none">
                  <line
                    x1={hoverX}
                    x2={hoverX}
                    y1={PAD.top}
                    y2={PAD.top + plotH}
                    stroke="hsl(var(--border-strong))"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                  {series.map((s) =>
                    s.values[hover] === null ? null : (
                      <circle
                        key={s.id}
                        cx={hoverX}
                        cy={y(s.values[hover] as number)}
                        r={4}
                        fill={s.color}
                        stroke="hsl(var(--card))"
                        strokeWidth={2}
                        vectorEffect="non-scaling-stroke"
                      />
                    ),
                  )}
                </g>
              )}
            </g>

            <rect
              x={PAD.left}
              y={PAD.top}
              width={plotW}
              height={plotH}
              fill="transparent"
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
            />

            {!hasData && (
              <text
                x={PAD.left + plotW / 2}
                y={PAD.top + plotH / 2}
                textAnchor="middle"
                dy="0.32em"
                className="fill-muted-foreground text-xs"
              >
                {emptyHint}
              </text>
            )}
          </svg>
        )}

        {hover !== null && width > 0 && (
          <div
            className="pointer-events-none absolute top-0 z-10 min-w-36 -translate-x-1/2 rounded-md border border-border bg-popover px-2.5 py-2 text-xs shadow-medium"
            style={{ left: tooltipLeft }}
          >
            <p className="mb-1 font-mono text-2xs text-muted-foreground">{formatClock(times[hover], true)}</p>
            {series.map((s) => (
              <p key={s.id} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <span className="inline-block h-0.5 w-3 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
                  {s.label}
                </span>
                <span className="font-mono tabular-nums text-foreground">
                  {s.values[hover] === null ? "–" : format(s.values[hover] as number)}
                </span>
              </p>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Meters                                                              */
/* ------------------------------------------------------------------ */

function Meter({ label, used, total, percent }: { label: string; used: number; total: number; percent: number }) {
  const pct = Math.max(0, Math.min(100, percent || 0));
  const level = pct >= 95 ? "critical" : pct >= 80 ? "high" : "ok";
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{label}</span>
        <span className="font-mono text-sm tabular-nums">{pct.toFixed(1)}%</span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-sm bg-sunken"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <div
          className={cn(
            "h-full rounded-sm transition-[width] duration-300 ease-smooth",
            level === "critical" ? "bg-destructive" : level === "high" ? "bg-warning" : "bg-primary",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex items-center justify-between gap-3 font-mono text-xs tabular-nums text-muted-foreground">
        <span>
          {formatBytes(used)} of {formatBytes(total)}
        </span>
        {level !== "ok" && (
          <span className={cn("flex items-center gap-1 font-sans", level === "critical" ? "text-destructive" : "text-warning")}>
            <CircleAlert className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {level === "critical" ? "Almost full" : "Running high"}
          </span>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/**
 * connecting:   first attempt
 * live:         socket open
 * reconnecting: dropped, retrying with backoff (server restart, blip)
 * unreachable:  several retries failed; the server is likely down
 * offline:      the browser has no network
 */
type LiveState = "connecting" | "live" | "reconnecting" | "unreachable" | "offline";

/** Failed attempts before "reconnecting" turns into "unreachable" (~7s). */
const UNREACHABLE_AFTER = 3;

const LIVE_LABEL: Record<LiveState, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
  unreachable: "Can't reach the server. Retrying",
  offline: "Offline. Waiting for the network",
};

export function UsageDashboard() {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [liveState, setLiveState] = useState<LiveState>("connecting");
  const connected = liveState === "live";
  const retryNowRef = useRef<() => void>(() => {});
  const [period, setPeriod] = useState<Period>("1h");
  const [now, setNow] = useState(() => Date.now());

  // Live stats socket. Reconnects with capped backoff; connection trouble is
  // shown by the quiet indicator in the header (no toasts: a reconnect loop
  // would produce one per attempt), plus an inline notice if nothing loaded.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: number | undefined;
    let attempt = 0;
    let disposed = false;

    const markDisconnected = () => {
      if (!navigator.onLine) setLiveState("offline");
      else setLiveState(attempt >= UNREACHABLE_AFTER ? "unreachable" : "reconnecting");
    };

    const scheduleReconnect = () => {
      // Without a network, wait for the "online" event instead of spinning.
      if (disposed || !navigator.onLine) return;
      const delay = Math.min(30_000, 1_000 * 2 ** attempt) + Math.random() * 500;
      attempt += 1;
      window.clearTimeout(retry);
      retry = window.setTimeout(connect, delay);
    };

    function connect() {
      if (disposed || ws) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      try {
        ws = new WebSocket(`${protocol}//${window.location.host}/ws/stats`);
      } catch {
        // Only a malformed URL or blocked port throws; retry like a drop.
        ws = null;
        markDisconnected();
        scheduleReconnect();
        return;
      }
      ws.onopen = () => {
        attempt = 0;
        setLiveState("live");
      };
      ws.onmessage = (e) => {
        let data: UsageStats;
        try {
          data = JSON.parse(e.data);
        } catch {
          // Malformed frame: skip it, the next sample replaces it.
          return;
        }
        if (typeof data?.requests !== "number" || !data.startTime) return;
        const t = Date.now();
        setStats(data);
        setNow(t);
        setSamples((prev) => {
          const base = prev.length ? prev : loadHistory(data.startTime);
          const next = [...base];
          // Collapse samples that arrive within a few seconds (reconnects).
          if (next.length && t - next[next.length - 1].t < 10_000) next.pop();
          next.push(toSample(data, t));
          const cutoff = t - HISTORY_MAX_AGE;
          const trimmed = next.filter((s) => s.t >= cutoff);
          saveHistory(data.startTime, trimmed);
          return trimmed;
        });
      };
      // onclose always follows onerror; reconnect is handled there.
      ws.onerror = () => {};
      ws.onclose = () => {
        ws = null;
        if (disposed) return;
        markDisconnected();
        scheduleReconnect();
      };
    }

    // Skip the remaining backoff when the network or the tab comes back, or
    // when the user asks.
    const retryNow = () => {
      if (disposed || ws) return;
      window.clearTimeout(retry);
      attempt = 0;
      setLiveState("reconnecting");
      connect();
    };
    retryNowRef.current = retryNow;
    const onOffline = () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) setLiveState("offline");
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") retryNow();
    };
    window.addEventListener("online", retryNow);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      window.removeEventListener("online", retryNow);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
        ws = null;
      }
    };
  }, []);

  // Keep the time axis sliding between socket ticks.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const periodDef = PERIODS.find((p) => p.id === period)!;
  const domain: [number, number] = [now - periodDef.ms, now];

  const view = useMemo(() => {
    const inWindow = samples.filter((s) => s.t >= domain[0]);
    // Counter at (or just before) the start of the window, for deltas.
    const before = [...samples].reverse().find((s) => s.t < domain[0]);
    const baseline = before ?? inWindow[0];
    const last = samples[samples.length - 1];
    const delta = (k: keyof Omit<Sample, "t">) =>
      baseline && last && last !== baseline ? Math.max(0, last[k] - baseline[k]) : null;

    // Per-minute rates between consecutive samples.
    const times: number[] = [];
    const req: (number | null)[] = [];
    const up: (number | null)[] = [];
    const down: (number | null)[] = [];
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      if (b.t < domain[0]) continue;
      const mins = (b.t - a.t) / 60_000;
      times.push(b.t);
      if (mins <= 0 || b.t - a.t > GAP_MS) {
        req.push(null);
        up.push(null);
        down.push(null);
        continue;
      }
      req.push(Math.max(0, b.requests - a.requests) / mins);
      up.push(Math.max(0, b.bytesUp - a.bytesUp) / mins);
      down.push(Math.max(0, b.bytesDown - a.bytesDown) / mins);
    }
    return {
      times,
      req,
      up,
      down,
      delta: {
        requests: delta("requests"),
        downloads: delta("downloads"),
        uploads: delta("uploads"),
        bytes: (() => {
          const u = delta("bytesUp");
          const d = delta("bytesDown");
          return u === null || d === null ? null : u + d;
        })(),
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [samples, domain[0]]);

  const storage = stats?.storage;
  const storageLimit = storage
    ? storage.allocatedBytes > 0
      ? storage.allocatedBytes
      : storage.totalBytes
    : 0;

  return (
    <Page>
      <PageHeader
        title="Usage"
        description={
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "inline-block size-1.5 rounded-full",
                  connected
                    ? "bg-success animate-pulse-dot"
                    : liveState === "unreachable" || liveState === "offline"
                      ? "bg-destructive"
                      : "bg-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span role="status" aria-live="polite">
                {LIVE_LABEL[liveState]}
              </span>
            </span>
            {stats && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Up <span className="tabular-nums text-foreground">{formatUptime(stats.startTime)}</span>
                </span>
                <span aria-hidden="true">·</span>
                <span>Totals since {new Date(stats.startTime).toLocaleDateString()}</span>
              </>
            )}
          </span>
        }
        actions={
          <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
            <SelectTrigger aria-label="Period" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {PERIODS.map(({ id, label }) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      {!stats && (liveState === "unreachable" || liveState === "offline") && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-destructive/10 px-4 py-2.5 text-sm text-destructive"
        >
          <span className="flex items-center gap-2">
            <CircleAlert className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            Couldn't load usage stats.{" "}
            {describeError(new ApiError({ kind: liveState === "offline" ? "offline" : "unreachable" }))}
          </span>
          <Button variant="ghost" size="sm" onClick={() => retryNowRef.current()}>
            Try again
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Requests"
          value={stats ? intFmt.format(stats.requests) : null}
          delta={view.delta.requests === null ? null : `+${intFmt.format(view.delta.requests)}`}
          periodWords={periodDef.words}
        />
        <StatTile
          label="Downloads"
          value={stats ? intFmt.format(stats.downloads) : null}
          delta={view.delta.downloads === null ? null : `+${intFmt.format(view.delta.downloads)}`}
          periodWords={periodDef.words}
        />
        <StatTile
          label="Uploads"
          value={stats ? intFmt.format(stats.uploads) : null}
          delta={view.delta.uploads === null ? null : `+${intFmt.format(view.delta.uploads)}`}
          periodWords={periodDef.words}
        />
        <StatTile
          label="Transferred"
          value={stats ? formatBytes((stats.bytesUploaded || 0) + (stats.bytesDownloaded || 0)) : null}
          delta={view.delta.bytes === null ? null : `+${formatBytes(view.delta.bytes)}`}
          periodWords={periodDef.words}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <LineChart
          title="Requests"
          description="Requests per minute"
          times={view.times}
          domain={domain}
          format={formatRate}
          emptyHint="Collecting data. The server reports once a minute."
          series={[{ id: "req", label: "Requests", color: "hsl(var(--primary))", values: view.req }]}
        />
        <LineChart
          title="Bandwidth"
          description="Bytes per minute"
          times={view.times}
          domain={domain}
          format={formatBytes}
          minMax={1000}
          emptyHint="Collecting data. The server reports once a minute."
          series={[
            { id: "down", label: "Downloaded", color: "hsl(var(--primary))", values: view.down },
            { id: "up", label: "Uploaded", color: "hsl(var(--info))", dashed: true, values: view.up },
          ]}
        />
      </div>

      {(storage || stats?.system) && (
        <section className="rounded-lg border border-border bg-card p-5 shadow-subtle">
          <h2 className="text-base font-semibold">Storage and system</h2>
          <div className="mt-4 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {storage && storageLimit > 0 && (
              <Meter
                label={storage.allocatedBytes > 0 ? "Storage quota" : "Shared folder"}
                used={storage.usedBytes}
                total={storageLimit}
                percent={storage.usagePercent}
              />
            )}
            {stats?.system && (
              <>
                <Meter
                  label="Disk"
                  used={stats.system.disk.used}
                  total={stats.system.disk.total}
                  percent={stats.system.disk.percent}
                />
                <Meter
                  label="Memory"
                  used={stats.system.memory.used}
                  total={stats.system.memory.total}
                  percent={stats.system.memory.percent}
                />
                <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">CPU cores</dt>
                  <dd className="text-right font-mono tabular-nums">{stats.system.cpu.cores}</dd>
                  <dt className="text-muted-foreground">Goroutines</dt>
                  <dd className="text-right font-mono tabular-nums">{intFmt.format(stats.system.cpu.goroutines)}</dd>
                  <dt className="text-muted-foreground">Disk free</dt>
                  <dd className="text-right font-mono tabular-nums">{formatBytes(stats.system.disk.free)}</dd>
                </dl>
              </>
            )}
          </div>
        </section>
      )}
    </Page>
  );
}
