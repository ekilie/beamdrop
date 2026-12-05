import { Check, Copy, Link2, Settings2 } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { AnimatePresence as MotionPresence, motion as m } from 'motion/react';
import { AnimateIcon } from '@animate-ui/react/icons';

import { Button, type ButtonProps } from '@/components/ui/button';
import { Copy as AnimatedCopy } from '@/components/animate-ui/icons/copy';
import { Check as AnimatedCheck } from '@/components/animate-ui/icons/check';
import { toast } from '@/hooks/use-toast';
import { copyText as copyToClipboard } from '@/lib/clipboard';
import { cn } from '@/lib/utils';

interface SkillCardProps {
  title?: string;
  icon?: ReactNode;
  valueToCopy?: string;

  copiedText?: string;
  copyText?: string;

  showSettings?: boolean;
  loading?: boolean;

  onSettingsClick?: () => void;
  className?: string;
}

/**
 * Label chip + copy button that confirms in place (Watermelon "copy-confirm").
 * Use for copying share links and API keys.
 */
export default function CopyConfirm({
  title = 'Share link',
  icon = <Link2 className="size-4" strokeWidth={1.75} />,
  valueToCopy = '',

  copiedText = 'Copied',
  copyText = 'Copy',

  showSettings = true,
  loading = false,

  onSettingsClick = () => {},
  className,
}: SkillCardProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function handleCopy() {
    try {
      await copyToClipboard(valueToCopy);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className={cn('inline-flex items-center gap-2', className)}>
      <div className="flex">
        <div
          className={cn(
            'flex h-9 min-w-0 items-center gap-2 border border-border bg-card px-3 shadow-subtle',
            showSettings ? 'rounded-l-md' : 'rounded-md',
          )}
        >
          <span className="shrink-0 text-muted-foreground">{icon}</span>
          <span className="truncate text-sm font-medium text-card-foreground">
            {title}
          </span>
        </div>

        {showSettings && (
          <button
            type="button"
            onClick={onSettingsClick}
            aria-label={`${title} settings`}
            className="-ml-px grid h-9 w-9 place-items-center rounded-r-md border border-border bg-card text-muted-foreground shadow-subtle transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <Settings2 className="size-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      <button
        type="button"
        disabled={loading}
        onClick={handleCopy}
        aria-live="polite"
        className={cn(
          'relative inline-flex h-9 items-center justify-center gap-2 overflow-hidden rounded-md px-3.5 text-sm font-medium shadow-subtle',
          'transition-[background-color,transform] duration-150 ease-smooth active:translate-y-px',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          'disabled:pointer-events-none disabled:opacity-50',
          copied
            ? 'bg-success text-success-foreground'
            : 'bg-primary text-primary-foreground hover:bg-primary/90',
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={copied ? 'check' : 'copy'}
            initial={{ opacity: 0, scale: 0.4, filter: 'blur(3px)' }}
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.4, filter: 'blur(3px)' }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
            className="grid place-items-center"
          >
            {copied ? (
              <Check className="size-4" strokeWidth={1.75} />
            ) : (
              <Copy className="size-4" strokeWidth={1.75} />
            )}
          </motion.span>
        </AnimatePresence>

        <AnimatedText from={copyText} to={copiedText} isCopied={copied} />
      </button>
    </div>
  );
}

const AnimatedText = ({
  from,
  to,
  isCopied,
}: {
  from: string;
  to: string;
  isCopied: boolean;
}) => {
  const activeText = isCopied ? to : from;

  return (
    <span className="flex will-change-transform">
      <AnimatePresence mode="popLayout" initial={false}>
        {activeText.split('').map((char, index) => {
          const displayChar = char === ' ' ? ' ' : char;

          return (
            <motion.span
              key={char + index}
              layout
              initial={{ opacity: 0, y: 4 }}
              animate={{
                opacity: 1,
                y: 0,
                transition: {
                  type: 'spring',
                  stiffness: 300,
                  damping: 24,
                  delay: 0.02 * index,
                },
              }}
              exit={{ opacity: 0, y: -4 }}
            >
              {displayChar}
            </motion.span>
          );
        })}
      </AnimatePresence>
    </span>
  );
};

interface CopyConfirmButtonProps {
  value: string;
  label?: string;
  copiedLabel?: string;
  /** Hide the text label (icon-only button); the label is still used for aria. */
  iconOnly?: boolean;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  className?: string;
}

/**
 * Copy button following Watermelon UI's `copy-confirm` interaction (icon
 * blur-swaps to a check, label flips to "Copied", reverts after ~1.8s), rebuilt
 * on our Button primitive so it fits tables/inputs and works without the
 * async Clipboard API. Use this compact form in tables and inline fields; use the default
 * CopyConfirm export for the labelled chip + button composite.
 */
export function CopyConfirmButton({
  value,
  label = "Copy",
  copiedLabel = "Copied",
  iconOnly = false,
  variant = "outline",
  size,
  className,
}: CopyConfirmButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleCopy = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      await copyToClipboard(value);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({
        title: "Couldn't copy",
        description: "The browser blocked clipboard access. Select the text and copy it manually.",
        variant: "destructive",
      });
    }
  };

  const tintOnCopy = variant !== "default" && variant !== "destructive";

  return (
    <AnimateIcon animateOnHover asChild>
      <Button
        type="button"
        variant={variant}
        size={size ?? (iconOnly ? "icon-sm" : "default")}
        onClick={handleCopy}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? label : undefined}
        className={cn(copied && tintOnCopy && "text-success hover:text-success", className)}
      >
        <span className="relative grid size-4 place-items-center">
          <MotionPresence mode="popLayout" initial={false}>
            <m.span
              key={copied ? "check" : "copy"}
              className="grid place-items-center"
              initial={{ opacity: 0, scale: 0.4, filter: "blur(3px)" }}
              animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
              exit={{ opacity: 0, scale: 0.4, filter: "blur(3px)" }}
              transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
            >
              {copied ? <AnimatedCheck size={16} /> : <AnimatedCopy size={16} />}
            </m.span>
          </MotionPresence>
        </span>
        {iconOnly ? (
          <span className="sr-only" aria-live="polite">
            {copied ? copiedLabel : ""}
          </span>
        ) : (
          <span aria-live="polite">{copied ? copiedLabel : label}</span>
        )}
      </Button>
    </AnimateIcon>
  );
}
