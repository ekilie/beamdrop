'use client';

import { motion, AnimatePresence } from 'motion/react';

import { useState, useEffect, type FC } from 'react';

export interface LabeledProgressIndicatorProps {
  labels: string[];
  progress?: string;
  intervalMs?: number;
  showThemeToggle?: boolean;
}

/** Progress bar with a rotating status label (Watermelon "labeled-progress-indicator"). */
export const LabeledProgressIndicator: FC<LabeledProgressIndicatorProps> = ({
  labels,
  progress = '55%',
  intervalMs = 2000,
}) => {
  const [labelIndex, setLabelIndex] = useState(0);

  useEffect(() => {
    if (labels.length < 2) return;
    const interval = setInterval(() => {
      setLabelIndex((prev) => (prev + 1) % labels.length);
    }, intervalMs);

    return () => clearInterval(interval);
  }, [labels.length, intervalMs]);

  const numeric = Number.parseFloat(progress);

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <div className="relative h-5 min-w-0 flex-1 overflow-hidden">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={labelIndex}
              initial={{ opacity: 0, y: 8, filter: 'blur(3px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, y: -8, filter: 'blur(3px)' }}
              transition={{ type: 'spring', stiffness: 380, damping: 32 }}
              className="block truncate text-sm text-muted-foreground"
            >
              {labels[labelIndex % Math.max(labels.length, 1)]}
            </motion.span>
          </AnimatePresence>
        </div>
        <span className="shrink-0 font-mono text-xs tabular-nums text-foreground">
          {progress}
        </span>
      </div>

      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Number.isFinite(numeric) ? Math.round(numeric) : undefined}
        aria-valuetext={labels[labelIndex]}
        className="h-1.5 w-full overflow-hidden rounded-full bg-sunken shadow-[inset_0_0_0_1px_hsl(var(--border))]"
      >
        <motion.div
          initial={{ width: '0%' }}
          animate={{ width: progress }}
          transition={{ duration: 0.4, ease: [0.2, 0.8, 0.2, 1] }}
          className="h-full rounded-full bg-primary"
        />
      </div>
    </div>
  );
};
