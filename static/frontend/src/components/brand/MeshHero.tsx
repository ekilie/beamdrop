import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FloatingFileGlyphs, type GlyphSpec } from "./FloatingFileGlyphs";

interface MeshPanelProps {
  glyphs: GlyphSpec[];
  className?: string;
  children?: ReactNode;
}

/**
 * Grainy mesh-gradient surface with floating file glyphs. Children sit above
 * the glyphs; a soft espresso scrim at the bottom keeps white captions legible.
 */
export function MeshPanel({ glyphs, className, children }: MeshPanelProps) {
  return (
    <div className={cn("mesh-gradient rounded-xl", className)}>
      <FloatingFileGlyphs items={glyphs} />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-[hsl(var(--mesh-5)/0.55)] to-transparent"
      />
      {children}
    </div>
  );
}

const DEFAULT_INTERVAL = 5000;

/**
 * Bottom-left caption carousel: dash indicators + one line of copy that
 * cross-fades every few seconds. Pauses while hovered or focused.
 */
export function CaptionCarousel({
  captions,
  interval = DEFAULT_INTERVAL,
  className,
}: {
  captions: string[];
  interval?: number;
  className?: string;
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused || captions.length < 2) return;
    const id = window.setInterval(() => setIndex((i) => (i + 1) % captions.length), interval);
    return () => window.clearInterval(id);
  }, [paused, captions.length, interval]);

  return (
    <div
      className={cn("flex flex-col gap-4", className)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="grid max-w-[30ch]">
        {captions.map((text, i) => (
          <p
            key={text}
            aria-hidden={i !== index}
            className={cn(
              "col-start-1 row-start-1 font-display text-2xl font-medium leading-tight tracking-[-0.025em] text-white transition-opacity duration-500 ease-smooth lg:text-3xl",
              i === index ? "opacity-100" : "opacity-0",
            )}
          >
            {text}
          </p>
        ))}
      </div>
      <div className="flex items-center gap-1.5" role="group" aria-label="Highlights">
        {captions.map((text, i) => (
          <button
            key={text}
            type="button"
            onClick={() => setIndex(i)}
            aria-label={`Show highlight ${i + 1} of ${captions.length}`}
            aria-current={i === index}
            className="group -my-3 px-1 py-3 focus-visible:outline-white"
          >
            <span
              className={cn(
                "block h-[3px] rounded-full transition-[width,background-color] duration-300 ease-smooth",
                i === index ? "w-7 bg-white/80" : "w-3.5 bg-white/35 group-hover:bg-white/55",
              )}
            />
          </button>
        ))}
      </div>
    </div>
  );
}
