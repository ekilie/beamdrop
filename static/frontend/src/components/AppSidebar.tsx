import { useEffect, useState, type ComponentType } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { AnimateIcon } from "@animate-ui/react/icons";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LogoMark } from "@/components/brand/Logo";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { DOCS_URL } from "@/lib/links";
import { useAuth } from "@/context/auth";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Navigation model (shared with the top bar)                          */
/* ------------------------------------------------------------------ */

type IconComponent = ComponentType<{ size?: number; className?: string }>;

export type NavPath =
  | "/"
  | "/shares"
  | "/api-keys"
  | "/webhooks"
  | "/mcp"
  | "/api-docs"
  | "/usage"
  | "/logs"
  | "/settings";

export interface NavItem {
  to: NavPath;
  label: string;
  icon: IconComponent;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Files",
    items: [
      { to: "/", label: "Files", icon: PlaceIcon.files },
      { to: "/shares", label: "Shares", icon: PlaceIcon.shares },
    ],
  },
  {
    label: "Developer",
    items: [
      { to: "/api-keys", label: "API keys", icon: PlaceIcon.apiKeys },
      { to: "/webhooks", label: "Webhooks", icon: PlaceIcon.webhooks },
      { to: "/mcp", label: "MCP", icon: PlaceIcon.mcp },
      { to: "/api-docs", label: "API docs", icon: PlaceIcon.apiDocs },
    ],
  },
  {
    label: "System",
    items: [
      { to: "/usage", label: "Usage", icon: PlaceIcon.usage },
      { to: "/logs", label: "Logs", icon: PlaceIcon.logs },
      { to: "/settings", label: "Settings", icon: PlaceIcon.settings },
    ],
  },
];

export function isNavActive(to: NavPath, pathname: string): boolean {
  if (to === "/") return pathname === "/";
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** The nav group + item for a pathname, if it is a known page. */
export function findNavItem(
  pathname: string,
): { group: NavGroup; item: NavItem } | null {
  for (const group of NAV_GROUPS) {
    const item = group.items.find((i) => isNavActive(i.to, pathname));
    if (item) return { group, item };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Server stats over /ws/stats                                         */
/* ------------------------------------------------------------------ */

interface Usage {
  total: number;
  used: number;
  percent: number;
}

interface ServerStats {
  downloads: number;
  uploads: number;
  requests: number;
  startTime: string | null;
  memory?: Usage;
  disk?: Usage;
  cpuCores?: number;
  goroutines?: number;
}

/**
 * connecting:   first connection attempt
 * online:       socket open, stats are live
 * reconnecting: socket dropped, retrying (server restarting, brief blip)
 * unreachable:  several retries failed; the server is likely down
 * offline:      the browser itself has no network
 */
type ConnectionState = "connecting" | "online" | "reconnecting" | "unreachable" | "offline";

/** Failed attempts before "reconnecting" turns into "unreachable" (~7s). */
const UNREACHABLE_AFTER = 3;

const num = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

function parseUsage(v: unknown): Usage | undefined {
  const o = record(v);
  if (typeof o.percent !== "number") return undefined;
  return { total: num(o.total), used: num(o.used), percent: num(o.percent) };
}

function parseStats(raw: string): ServerStats | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    // Malformed frame: the caller skips it and waits for the next sample.
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const d = record(data);
  const system = record(d.system);
  const cpu = record(system.cpu);
  const startTime =
    typeof d.startTime === "string" && !Number.isNaN(Date.parse(d.startTime))
      ? d.startTime
      : null;
  return {
    downloads: num(d.downloads),
    uploads: num(d.uploads),
    requests: num(d.requests),
    startTime,
    memory: parseUsage(system.memory),
    disk: parseUsage(system.disk),
    cpuCores: typeof cpu.cores === "number" ? cpu.cores : undefined,
    goroutines: typeof cpu.goroutines === "number" ? cpu.goroutines : undefined,
  };
}

/**
 * A single WebSocket to /ws/stats for the lifetime of the sidebar.
 * wss:// on https pages, capped exponential backoff on disconnect,
 * full teardown on unmount.
 */
function useServerStats() {
  const [stats, setStats] = useState<ServerStats | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let disposed = false;

    // Quiet by design: the status pill is the only signal. No toasts, since a
    // reconnect loop would otherwise produce one per attempt.
    const markDisconnected = () => {
      if (!navigator.onLine) setConnection("offline");
      else setConnection(attempt >= UNREACHABLE_AFTER ? "unreachable" : "reconnecting");
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      // No point retrying without a network; the "online" event resumes.
      if (!navigator.onLine) return;
      const delay =
        Math.min(30_000, 1_000 * 2 ** attempt) + Math.random() * 500;
      attempt += 1;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, delay);
    };

    function connect() {
      if (disposed || socket) return;
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      try {
        socket = new WebSocket(`${scheme}://${window.location.host}/ws/stats`);
      } catch {
        // Constructor only throws for a malformed URL or blocked port;
        // treat it like a failed connection and keep retrying quietly.
        socket = null;
        markDisconnected();
        scheduleReconnect();
        return;
      }
      socket.onopen = () => {
        attempt = 0;
        setConnection("online");
      };
      socket.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        // Malformed frames are skipped; the next sample replaces them.
        const next = parseStats(event.data);
        if (next) setStats(next);
      };
      // onclose always follows onerror; reconnect is handled there.
      socket.onerror = () => {};
      socket.onclose = () => {
        socket = null;
        if (disposed) return;
        markDisconnected();
        scheduleReconnect();
      };
    }

    // Retry straight away when the network or the tab comes back instead of
    // waiting out a long backoff.
    const retryNow = () => {
      if (disposed || socket) return;
      clearTimeout(retryTimer);
      attempt = 0;
      setConnection("reconnecting");
      connect();
    };
    const onOffline = () => {
      if (!socket || socket.readyState !== WebSocket.OPEN) setConnection("offline");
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
      clearTimeout(retryTimer);
      window.removeEventListener("online", retryNow);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
        socket = null;
      }
    };
  }, []);

  return { stats, connection };
}

function useUptime(startTime: string | null | undefined): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (!startTime) return "—";
  const diff = Math.max(0, now - new Date(startTime).getTime());
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let size = bytes;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(size >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

const STATUS_LABEL: Record<ConnectionState, string> = {
  online: "Online",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  unreachable: "Unreachable",
  offline: "Offline",
};

const STATUS_HINT: Record<ConnectionState, string> = {
  online: "Connected to the server",
  connecting: "Connecting to the server",
  reconnecting: "Lost the live connection. Reconnecting",
  unreachable: "Can't reach the server. It may have stopped. Still retrying",
  offline: "Your device is offline. Reconnects when the network returns",
};

function StatusPill({
  connection,
  uptime,
  showTooltip,
}: {
  connection: ConnectionState;
  uptime: string;
  showTooltip: boolean;
}) {
  const label = STATUS_LABEL[connection];
  const online = connection === "online";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "flex h-7 items-center gap-2 rounded-md border border-sidebar-border bg-background/60 px-2",
            "group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:px-0",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              connection === "online" && "bg-success animate-pulse-dot",
              (connection === "connecting" || connection === "reconnecting") &&
                "bg-warning",
              (connection === "unreachable" || connection === "offline") &&
                "bg-destructive",
            )}
          />
          <span className="text-xs text-sidebar-foreground group-data-[collapsible=icon]:sr-only">
            {label}
          </span>
          {/* Uptime is only known while connected; a stale figure would mislead. */}
          {online && (
            <span className="ml-auto font-mono text-2xs text-muted-foreground group-data-[collapsible=icon]:hidden">
              up {uptime}
            </span>
          )}
        </div>
      </TooltipTrigger>
      {/* Expanded sidebar shows the label already; explain non-online states anyway. */}
      <TooltipContent side="right" hidden={online && !showTooltip}>
        {online ? `${label} · up ${uptime}` : STATUS_HINT[connection]}
      </TooltipContent>
    </Tooltip>
  );
}

function Counter({ label, value }: { label: string; value?: number }) {
  return (
    <div className="min-w-0 rounded-md px-2 py-1.5">
      <p className="font-mono text-sm text-sidebar-foreground">
        {value === undefined ? "—" : compact.format(value)}
      </p>
      <p className="truncate text-2xs text-muted-foreground">{label}</p>
    </div>
  );
}

function Meter({ label, usage }: { label: string; usage?: Usage }) {
  const pct = usage ? Math.min(100, Math.max(0, usage.percent)) : 0;
  const high = pct >= 85;
  return (
    <div className="space-y-1 px-2 py-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-sidebar-foreground/80">{label}</span>
        <span
          className={cn(
            "font-mono text-2xs",
            high ? "text-warning" : "text-muted-foreground",
          )}
        >
          {usage
            ? `${formatBytes(usage.used)} / ${formatBytes(usage.total)}`
            : "—"}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${label} usage`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-valuetext={usage ? `${pct.toFixed(0)}%` : "Unknown"}
        className="h-1 w-full overflow-hidden rounded-full bg-sunken"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500 ease-smooth",
            high ? "bg-warning" : "bg-primary",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Sidebar                                                             */
/* ------------------------------------------------------------------ */

export function AppSidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { isAuthEnabled, logout } = useAuth();
  const { stats, connection } = useServerStats();
  const uptime = useUptime(stats?.startTime);
  const { state, isMobile, setOpenMobile } = useSidebar();
  const collapsedDesktop = state === "collapsed" && !isMobile;

  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-3 px-3 pb-2 pt-3 group-data-[collapsible=icon]:px-2">
        <Link
          to="/"
          onClick={closeOnMobile}
          aria-label="Beamdrop home"
          className="flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:justify-center"
        >
          <LogoMark className="size-7" />
          <span className="font-display text-[1.125rem] font-semibold leading-none tracking-[-0.035em] text-sidebar-foreground group-data-[collapsible=icon]:hidden">
            beamdrop
          </span>
        </Link>
        <StatusPill
          connection={connection}
          uptime={uptime}
          showTooltip={collapsedDesktop}
        />
      </SidebarHeader>

      <SidebarContent className="scrollbar-thin">
        {NAV_GROUPS.map((group) => (
          <SidebarGroup key={group.label} className="py-1">
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <AnimateIcon key={item.to} animateOnHover asChild>
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          asChild
                          isActive={isNavActive(item.to, pathname)}
                          tooltip={item.label}
                        >
                          <Link to={item.to} onClick={closeOnMobile}>
                            <Icon size={16} />
                            <span>{item.label}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    </AnimateIcon>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}

        <SidebarSeparator className="group-data-[collapsible=icon]:hidden" />

        <SidebarGroup className="py-1 group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel>Server</SidebarGroupLabel>
          <SidebarGroupContent className="space-y-1">
            <div className="grid grid-cols-3">
              <Counter label="Downloads" value={stats?.downloads} />
              <Counter label="Uploads" value={stats?.uploads} />
              <Counter label="Requests" value={stats?.requests} />
            </div>
            <Meter label="Memory" usage={stats?.memory} />
            <Meter label="Disk" usage={stats?.disk} />
            {stats?.cpuCores !== undefined && (
              <p className="px-2 pt-0.5 font-mono text-2xs text-muted-foreground">
                {stats.cpuCores} cores
                {stats.goroutines !== undefined &&
                  ` · ${compact.format(stats.goroutines)} goroutines`}
              </p>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border p-2">
        <div className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
          <ThemeToggle />
          <Tooltip>
            <AnimateIcon animateOnHover asChild>
              <TooltipTrigger asChild>
                <Button
                  asChild
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-foreground"
                >
                  <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" aria-label="Documentation (opens docs.beamdrop.cloud)">
                    <PlaceIcon.apiDocs size={16} />
                  </a>
                </Button>
              </TooltipTrigger>
            </AnimateIcon>
            <TooltipContent side={collapsedDesktop ? "right" : "top"}>Documentation</TooltipContent>
          </Tooltip>
          {isAuthEnabled && (
            <Tooltip>
              <AnimateIcon animateOnHover asChild>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void logout()}
                    aria-label="Sign out"
                    className="ml-auto text-muted-foreground hover:text-foreground group-data-[collapsible=icon]:ml-0"
                  >
                    <ActionIcon.signOut size={16} />
                  </Button>
                </TooltipTrigger>
              </AnimateIcon>
              <TooltipContent side={collapsedDesktop ? "right" : "top"}>
                Sign out
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
