import type { CSSProperties } from "react";
import { Folder, Terminal, Link2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Paper-like file tiles that drift over a `.mesh-gradient` surface at three
 * depths. Purely decorative: the whole layer is aria-hidden.
 */

type Depth = "far" | "mid" | "near";
type Tone = "copper" | "slate" | "espresso" | "sage";

export type GlyphSpec =
  | { kind: "file"; ext: string; tone: Tone; x: number; y: number; depth: Depth; r: number; delay: number; mobile?: boolean }
  | { kind: "app"; icon: "folder" | "terminal" | "link"; tone: Tone; x: number; y: number; depth: Depth; r: number; delay: number; mobile?: boolean };

const chipFill: Record<Tone, string> = {
  copper: "fill-[hsl(var(--mesh-1))]",
  slate: "fill-[hsl(var(--mesh-4))]",
  espresso: "fill-[hsl(var(--mesh-5))]",
  sage: "fill-[hsl(var(--success))]",
};

const iconColor: Record<Tone, string> = {
  copper: "text-[hsl(var(--mesh-1))]",
  slate: "text-[hsl(var(--mesh-4))]",
  espresso: "text-[hsl(var(--mesh-5))]",
  sage: "text-[hsl(var(--success))]",
};

const appIcons: Record<"folder" | "terminal" | "link", LucideIcon> = {
  folder: Folder,
  terminal: Terminal,
  link: Link2,
};

// Size, focus and drift per depth. Far tiles are small, soft and slow.
const depthClass: Record<Depth, string> = {
  far: "w-7 sm:w-9 lg:w-10 blur-[2px] opacity-60",
  mid: "w-9 sm:w-11 lg:w-14 blur-[1px] opacity-90",
  near: "w-11 sm:w-14 lg:w-[4.75rem] [filter:drop-shadow(0_14px_18px_hsl(var(--mesh-5)/0.45))]",
};

const depthDuration: Record<Depth, number> = { far: 11, mid: 9, near: 7 };

function FileTile({ ext, tone }: { ext: string; tone: Tone }) {
  return (
    <svg viewBox="0 0 44 54" className="block h-auto w-full" focusable="false">
      <path
        d="M4 0h25l15 15v35a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z"
        className="fill-white/95"
      />
      <path d="M29 0v11a4 4 0 0 0 4 4h11Z" className="fill-[hsl(var(--mesh-5)/0.16)]" />
      <rect x="6" y="9" width="15" height="2.4" rx="1.2" className="fill-[hsl(var(--mesh-5)/0.14)]" />
      <rect x="6" y="15" width="26" height="2.4" rx="1.2" className="fill-[hsl(var(--mesh-5)/0.14)]" />
      <rect x="6" y="21" width="20" height="2.4" rx="1.2" className="fill-[hsl(var(--mesh-5)/0.14)]" />
      <rect x="5" y="34" width="34" height="13" rx="3" className={chipFill[tone]} />
      <text
        x="22"
        y="43.2"
        textAnchor="middle"
        className="fill-white font-mono"
        style={{ fontSize: 8.5, fontWeight: 600, letterSpacing: "0.04em" }}
      >
        {ext}
      </text>
    </svg>
  );
}

function AppTile({ icon, tone }: { icon: keyof typeof appIcons; tone: Tone }) {
  const Icon = appIcons[icon];
  return (
    <div className="grid aspect-square w-full place-items-center rounded-[24%] bg-white/90">
      <Icon className={cn("size-1/2", iconColor[tone])} strokeWidth={1.75} />
    </div>
  );
}

export function FloatingFileGlyphs({ items, className }: { items: GlyphSpec[]; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("pointer-events-none absolute inset-0", className)}>
      {items.map((g, i) => (
        <div
          key={i}
          className={cn(
            "absolute animate-float will-change-transform",
            depthClass[g.depth],
            g.mobile === false && "hidden sm:block",
          )}
          style={
            {
              left: `${g.x}%`,
              top: `${g.y}%`,
              "--r": `${g.r}deg`,
              animationDuration: `${depthDuration[g.depth]}s`,
              animationDelay: `-${g.delay}s`,
            } as CSSProperties
          }
        >
          {g.kind === "file" ? <FileTile ext={g.ext} tone={g.tone} /> : <AppTile icon={g.icon} tone={g.tone} />}
        </div>
      ))}
    </div>
  );
}

/** Login hero: a scattered field, bottom-left kept clear for the caption. */
export const LOGIN_GLYPHS: GlyphSpec[] = [
  { kind: "file", ext: "PDF", tone: "copper", x: 12, y: 14, depth: "near", r: -7, delay: 0 },
  { kind: "file", ext: "ZIP", tone: "espresso", x: 58, y: 8, depth: "far", r: 9, delay: 2.5 },
  { kind: "app", icon: "folder", tone: "copper", x: 38, y: 24, depth: "mid", r: 6, delay: 4 },
  { kind: "file", ext: "MP4", tone: "slate", x: 76, y: 22, depth: "mid", r: 5, delay: 1.2 },
  { kind: "file", ext: "PNG", tone: "sage", x: 22, y: 42, depth: "far", r: -11, delay: 5.5 },
  { kind: "file", ext: ".GO", tone: "slate", x: 54, y: 44, depth: "near", r: 4, delay: 3.1 },
  { kind: "file", ext: "CSV", tone: "sage", x: 86, y: 50, depth: "far", r: -5, delay: 6.4, mobile: false },
  { kind: "app", icon: "terminal", tone: "espresso", x: 74, y: 66, depth: "mid", r: -8, delay: 2, mobile: false },
  { kind: "file", ext: "TAR", tone: "copper", x: 46, y: 70, depth: "far", r: 12, delay: 7.3, mobile: false },
];

/** Share page header band: sparse, mostly right-weighted. */
export const SHARE_GLYPHS: GlyphSpec[] = [
  { kind: "file", ext: "PDF", tone: "copper", x: 76, y: 14, depth: "near", r: -6, delay: 0 },
  { kind: "file", ext: "ZIP", tone: "espresso", x: 90, y: 50, depth: "far", r: 10, delay: 3 },
  { kind: "app", icon: "link", tone: "slate", x: 16, y: 46, depth: "mid", r: 7, delay: 1.6 },
  { kind: "file", ext: "MP4", tone: "slate", x: 60, y: 8, depth: "mid", r: -4, delay: 4.4, mobile: false },
  { kind: "file", ext: "CSV", tone: "sage", x: 30, y: 12, depth: "far", r: -9, delay: 5.2, mobile: false },
];
