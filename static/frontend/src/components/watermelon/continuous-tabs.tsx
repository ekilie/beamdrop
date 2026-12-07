'use client';

import { useId, useState, type FC } from 'react';
import { motion, LayoutGroup } from 'motion/react';

import { cn } from '@/lib/utils';

interface TabItem {
  id: string;
  label: string;
}

interface ContinuousTabsProps {
  tabs?: TabItem[];
  defaultActiveId?: string;
  onChange?: (id: string) => void;
  /** Controlled active tab id (optional). */
  activeId?: string;
  className?: string;
  'aria-label'?: string;
}

const DEFAULT_TABS: TabItem[] = [
  { id: 'home', label: 'Home' },
  { id: 'interactions', label: 'Interactions' },
  { id: 'resources', label: 'Resources' },
  { id: 'docs', label: 'Docs' },
];

/** Sunken segmented control with a sliding raised pill (Watermelon "continuous-tabs"). */
export const ContinuousTabs: FC<ContinuousTabsProps> = ({
  tabs = DEFAULT_TABS,
  defaultActiveId = 'home',
  onChange,
  activeId,
  className,
  'aria-label': ariaLabel,
}) => {
  const [internal, setInternal] = useState<string>(defaultActiveId);
  const active = activeId ?? internal;
  const pillId = useId();

  const handleChange = (id: string) => {
    setInternal(id);
    onChange?.(id);
  };

  return (
    <LayoutGroup id={pillId}>
      <nav
        aria-label={ariaLabel}
        className={cn(
          'relative inline-flex h-9 items-center gap-0.5 rounded-md border border-border bg-sunken p-[3px]',
          'shadow-[inset_0_1px_2px_hsl(var(--foreground)/0.05)]',
          className,
        )}
      >
        {tabs.map((tab) => {
          const isActive = active === tab.id;

          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => handleChange(tab.id)}
              className={cn(
                'relative h-full rounded-[4px] px-3 text-sm font-medium outline-none transition-colors duration-150',
                'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-sunken',
                isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {isActive && (
                <motion.span
                  layoutId="active-pill"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-[4px] bg-card shadow-subtle"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </LayoutGroup>
  );
};
