'use client';

import { useEffect, useState, type FC } from 'react';
import { motion } from 'motion/react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';

import { cn } from '@/lib/utils';

interface SwitchModeProps {
  width?: number;
  height?: number;
  className?: string;
}

/**
 * Light/dark segmented switch (Watermelon "switch-mode", restyled to Beamdrop tokens).
 * Sunken track, raised card knob that slides under the active icon.
 */
export const SwitchMode: FC<SwitchModeProps> = ({
  width = 64,
  height = 32,
  className,
}) => {
  const [mounted, setMounted] = useState(false);
  const { resolvedTheme, setTheme } = useTheme();

  useEffect(() => {
    requestAnimationFrame(() => setMounted(true));
  }, []);

  // 1px border + 2px inner padding on each side
  const inset = 3;
  const knobW = (width - inset * 2) / 2;
  const knobH = height - inset * 2;
  const iconSize = Math.max(12, Math.min(16, Math.round(knobH * 0.62)));

  if (!mounted) {
    return (
      <div
        aria-hidden
        style={{ width, height }}
        className={cn('rounded-md border border-border bg-sunken', className)}
      />
    );
  }

  const isDark = resolvedTheme === 'dark';

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      aria-label="Toggle theme"
      aria-pressed={isDark}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-md border border-border bg-sunken',
        'shadow-[inset_0_1px_2px_hsl(var(--foreground)/0.05)] transition-colors duration-150 ease-smooth hover:border-border-strong',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        className,
      )}
      style={{ width, height }}
    >
      {/* KNOB */}
      <motion.span
        aria-hidden
        initial={false}
        animate={{ x: isDark ? knobW : 0 }}
        transition={{ type: 'spring', stiffness: 500, damping: 38 }}
        className="absolute rounded-[4px] border border-border bg-card shadow-subtle"
        style={{ top: inset - 1, left: inset - 1, width: knobW, height: knobH }}
      />

      {/* ICONS */}
      <span
        aria-hidden
        className="relative z-10 grid place-items-center"
        style={{ width: knobW, height: knobH, marginLeft: inset - 1 }}
      >
        <motion.span
          initial={false}
          animate={{ rotate: isDark ? -45 : 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 22 }}
          className={cn(
            'grid place-items-center transition-colors duration-150',
            isDark ? 'text-muted-foreground' : 'text-primary',
          )}
        >
          <Sun size={iconSize} strokeWidth={1.75} />
        </motion.span>
      </span>
      <span
        aria-hidden
        className="relative z-10 grid place-items-center"
        style={{ width: knobW, height: knobH }}
      >
        <motion.span
          initial={false}
          animate={{ rotate: isDark ? 0 : 20 }}
          transition={{ type: 'spring', stiffness: 300, damping: 22 }}
          className={cn(
            'grid place-items-center transition-colors duration-150',
            isDark ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          <Moon size={iconSize} strokeWidth={1.75} />
        </motion.span>
      </span>
    </button>
  );
};
