'use client';

import { type JSX, type ReactNode, useState } from 'react';
import { motion, type Transition } from 'motion/react';
import { ChevronLeft } from 'lucide-react';

import { cn } from '@/lib/utils';

const SPRING: Transition = {
  type: 'spring',
  bounce: 0.2,
  duration: 0.5,
};

export interface SplitButtonOption {
  label: string;
  icon?: ReactNode;
}

export interface SplitButtonProps {
  mainButton?: ReactNode;
  /** Choices shown when expanded: plain labels, or labels with a leading icon. */
  buttons?: Array<string | SplitButtonOption>;
  /** Called with the option label and index when an option is chosen. */
  onSelect?: (name: string, index: number) => void;
  className?: string;
  /** Anchor the button and its expanded row to the container's right edge (default centred). */
  align?: 'center' | 'end';
  /** Notified when the choice row opens or closes. */
  onOpenChange?: (open: boolean) => void;
}

const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/** Primary action that morphs into a row of choices (Watermelon "split-button"). */
export default function SplitButton({
  mainButton = 'New project',
  buttons = ['iOS', 'macOS', 'tvOS'],
  onSelect,
  className,
  align = 'center',
  onOpenChange,
}: SplitButtonProps = {}): JSX.Element {
  const [open, setOpenState] = useState<boolean>(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const anchor = align === 'end' ? 'right-0' : '';

  return (
    <div
      className={cn(
        'relative flex h-9 w-full items-center text-sm font-medium',
        align === 'end' ? 'justify-end' : 'justify-center',
        className,
      )}
    >
      <motion.button
        type="button"
        layout
        transition={SPRING}
        onClick={() => setOpen(true)}
        aria-expanded={open}
        tabIndex={open ? -1 : 0}
        className={cn(
          anchor,
          'absolute z-10 inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-md bg-primary px-3.5 text-primary-foreground shadow-subtle hover:bg-primary/90 [&_svg]:size-4',
          focusRing,
        )}
        initial={false}
        animate={{
          scaleX: open ? 1.3 : 1,
          scaleY: open ? 0.9 : 1,
          opacity: open ? 0 : 1,
          filter: open ? 'blur(6px)' : 'blur(0px)',
          pointerEvents: open ? 'none' : 'auto',
        }}
      >
        {mainButton}
      </motion.button>

      <motion.div
        layout
        transition={SPRING}
        className={cn('absolute z-0 flex items-center justify-center gap-1.5', anchor, align === 'end' && 'origin-right')}
        initial={false}
        aria-hidden={!open}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        animate={{
          scaleX: open ? 1 : 0.3,
          scaleY: open ? 1 : 0.9,
          opacity: open ? 1 : 0,
          filter: open ? 'blur(0px)' : 'blur(6px)',
          pointerEvents: open ? 'auto' : 'none',
        }}
      >
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Back"
          tabIndex={open ? 0 : -1}
          className={cn(
            'grid size-9 place-items-center rounded-md border border-border-strong bg-card text-muted-foreground shadow-subtle transition-colors duration-150 hover:bg-accent hover:text-accent-foreground',
            focusRing,
          )}
        >
          <ChevronLeft className="size-4" strokeWidth={1.75} />
        </button>

        {buttons.map((option, index) => {
          const { label: name, icon } = typeof option === 'string' ? { label: option, icon: undefined } : option;
          return (
          <button
            type="button"
            key={index}
            tabIndex={open ? 0 : -1}
            onClick={() => {
              setOpen(false);
              onSelect?.(name, index);
            }}
            className={cn(
              'inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-md border border-border-strong bg-card px-3 text-foreground [&_svg]:size-4 [&_svg]:text-muted-foreground shadow-subtle transition-colors duration-150 hover:bg-accent hover:text-accent-foreground',
              focusRing,
            )}
          >
            {icon}
            {name}
          </button>
          );
        })}
      </motion.div>
    </div>
  );
}
