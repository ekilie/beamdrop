import { cn } from "@/lib/utils";

type MarkTone = "brand" | "light";

interface LogoMarkProps {
  className?: string;
  /** "brand": copper tile, cream drop. "light": paper tile for use on the mesh. */
  tone?: MarkTone;
  /** Accessible name. Omit when the mark sits next to the wordmark. */
  title?: string;
}

/**
 * Beamdrop mark: a drop cut by two scan lines — a file "beamed" across the
 * network. Keep in sync with public/favicon.svg.
 */
export function LogoMark({ className, tone = "brand", title }: LogoMarkProps) {
  const tile = tone === "brand" ? "fill-primary" : "fill-white/90";
  const drop = tone === "brand" ? "fill-primary-foreground" : "fill-[hsl(var(--mesh-1))]";
  return (
    <svg
      viewBox="0 0 32 32"
      className={cn("size-7 shrink-0", className)}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title && <title>{title}</title>}
      <rect width="32" height="32" rx="8" className={tile} />
      <path
        d="M16 6.5S9.25 13.9 9.25 18.6a6.75 6.75 0 0 0 13.5 0C22.75 13.9 16 6.5 16 6.5Z"
        className={drop}
      />
      <rect x="11.25" y="17.4" width="9.5" height="1.8" rx=".9" className={tile} />
      <rect x="13.5" y="20.6" width="5" height="1.8" rx=".9" className={tile} />
    </svg>
  );
}

interface LogoProps extends LogoMarkProps {
  /** Classes for the wordmark text (e.g. colour on dark surfaces). */
  wordmarkClassName?: string;
  markClassName?: string;
}

/** Mark + "beamdrop" wordmark in the display face. */
export function Logo({ className, markClassName, wordmarkClassName, tone }: LogoProps) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark tone={tone} className={markClassName} />
      <span
        className={cn(
          "font-display text-[1.125rem] font-semibold leading-none tracking-[-0.035em] text-foreground",
          wordmarkClassName,
        )}
      >
        beamdrop
      </span>
    </span>
  );
}

export default Logo;
