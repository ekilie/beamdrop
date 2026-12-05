'use client';

import { useEffect, useRef, useState, type FC } from 'react';
import { copyText } from '@/lib/clipboard';
import { motion, AnimatePresence } from 'motion/react';
import { CircleCheck } from 'lucide-react';

export interface InlineCopyToastProps {
  code: string;
  copyDuration?: number;
}

/** Copyable value (key, path, URL) that confirms inline instead of via a toast. */
export const InlineToast: FC<InlineCopyToastProps> = ({
  code,
  copyDuration = 2000,
}) => {
  const [copied, setCopied] = useState<boolean>(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const handleCopy = async (): Promise<void> => {
    try {
      await copyText(code);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), copyDuration);
  };

  return (
    <div className="relative flex h-11 w-full min-w-0 items-center overflow-hidden rounded-lg border border-border bg-sunken pl-3 pr-1.5">
      <AnimatePresence>
        {copied && (
          <motion.div
            aria-hidden
            initial={{ x: '-100%' }}
            animate={{ x: '0%' }}
            exit={{ opacity: 0 }}
            transition={{ duration: copyDuration / 1000, ease: 'linear' }}
            className="absolute inset-0 bg-success/10"
          />
        )}
      </AnimatePresence>

      <div className="relative z-10 flex w-full min-w-0 items-center justify-between gap-3">
        <AnimatePresence mode="popLayout" initial={false}>
          {!copied ? (
            <motion.div
              key="copy"
              initial={{ opacity: 0, filter: 'blur(3px)' }}
              animate={{ opacity: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, filter: 'blur(3px)' }}
              transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
              className="flex w-full min-w-0 items-center justify-between gap-3"
            >
              <code className="truncate font-mono text-[13px] text-foreground">
                {code}
              </code>

              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex h-8 shrink-0 items-center rounded-md border border-border-strong bg-card px-3 text-[13px] font-medium text-foreground shadow-subtle transition-colors duration-150 hover:bg-accent active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sunken"
              >
                Copy
              </button>
            </motion.div>
          ) : (
            <motion.div
              key="copied"
              role="status"
              initial={{ opacity: 0, filter: 'blur(3px)' }}
              animate={{ opacity: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, filter: 'blur(3px)' }}
              transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
              className="flex h-8 w-full items-center justify-center gap-2 text-sm font-medium text-foreground"
            >
              <CircleCheck className="size-4 text-success" strokeWidth={1.75} />
              Copied to clipboard
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
