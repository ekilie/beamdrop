import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { SwitchMode } from "@/components/watermelon/switch-mode";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTheme } from "./ThemeProvider";

/**
 * Theme toggle. Renders the compact Watermelon segmented switch; when it sits
 * inside a sidebar collapsed to icon mode it swaps to a 32px square button so it
 * fits the 48px rail.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const isDark = mounted && resolvedTheme === "dark";

  return (
    <>
      <SwitchMode
        width={56}
        height={28}
        className={cn("group-data-[collapsible=icon]:hidden", className)}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Toggle theme"
        aria-pressed={isDark}
        title={isDark ? "Switch to light theme" : "Switch to dark theme"}
        onClick={() => setTheme(isDark ? "light" : "dark")}
        className="hidden text-muted-foreground hover:text-foreground group-data-[collapsible=icon]:inline-flex"
      >
        {isDark ? <Moon strokeWidth={1.75} /> : <Sun strokeWidth={1.75} />}
      </Button>
    </>
  );
}
