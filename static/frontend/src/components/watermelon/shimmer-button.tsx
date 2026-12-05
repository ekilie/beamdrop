import { cn } from "@/lib/utils";

interface ShimmerButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  children: React.ReactNode;
}

/** Single hero CTA only: primary button with a one-shot sheen on hover. */
export function ShimmerButton({ children, className, ...props }: ShimmerButtonProps) {
  return (
    <button
      className={cn(
        "group relative inline-flex h-11 items-center justify-center gap-2 overflow-hidden rounded-md px-5 text-[15px] font-medium",
        "bg-primary text-primary-foreground shadow-subtle [box-shadow:inset_0_1px_0_hsl(0_0%_100%/0.12),var(--shadow-subtle)]",
        "transition-[background-color,box-shadow,transform] duration-150 ease-smooth hover:bg-primary/90 hover:shadow-medium active:translate-y-px",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      <span className="relative z-10 inline-flex items-center gap-2">{children}</span>
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 -translate-x-full",
          "bg-gradient-to-r from-transparent via-primary-foreground/20 to-transparent",
          "transition-transform duration-700 ease-smooth group-hover:translate-x-full"
        )}
      />
    </button>
  );
}
