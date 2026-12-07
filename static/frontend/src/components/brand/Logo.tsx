import { cn } from "@/lib/utils";

interface LogoMarkProps {
  className?: string;
  /** Accessible name. Omit when the mark sits next to the wordmark. */
  title?: string;
}

/**
 * The Beamdrop mark, the same image as the favicon and the beamdrop.cloud
 * icon: the patterned brown tile with the white drive (public/icon-192x192.png).
 * It carries its own colours, so it reads the same in both themes and on the
 * mesh.
 */
export function LogoMark({ className, title }: LogoMarkProps) {
  return (
    <img
      src="/icon-192x192.png"
      alt={title ?? ""}
      aria-hidden={title ? undefined : true}
      width={192}
      height={192}
      decoding="async"
      draggable={false}
      className={cn("size-7 shrink-0 rounded-[22%]", className)}
    />
  );
}

interface LogoProps extends LogoMarkProps {
  /** Classes for the wordmark text (e.g. colour on dark surfaces). */
  wordmarkClassName?: string;
  markClassName?: string;
}

/** Mark + "beamdrop" wordmark in the display face. */
export function Logo({ className, markClassName, wordmarkClassName }: LogoProps) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark className={markClassName} />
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
