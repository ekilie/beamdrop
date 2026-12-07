'use client';

import { X, Link, QrCode } from 'lucide-react';
import { copyText } from '@/lib/clipboard';
import { notify } from '@/lib/notify';
import {
  AnimatePresence,
  motion,
  MotionConfig,
  type Transition,
} from 'motion/react';
import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import useMeasure from 'react-use-measure';

import { cn } from '@/lib/utils';

interface ShowQrProps {
  value: string;
  buttonLabel?: string;
  onCopy?: () => void;
  className?: string;
}

export const ShowQr = ({
  value,
  buttonLabel = 'Show QR code',
  onCopy,
  className,
}: ShowQrProps) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isCopied, setIsCopied] = useState(false);

  const [ref, bounds] = useMeasure();

  useEffect(() => {
    if (isCopied) {
      const t = setTimeout(() => setIsCopied(false), 2000);
      return () => clearTimeout(t);
    }
  }, [isCopied]);

  const springConfig: Transition = {
    type: 'spring',
    bounce: 0.25,
    visualDuration: 0.35,
  };

  const collapsedTransition: Transition = {
    type: 'spring',
    bounce: 0.15,
    visualDuration: 0.35,
  };

  return (
    <div className={cn('flex items-start', className)}>
      <MotionConfig
        transition={isExpanded ? springConfig : collapsedTransition}
      >
        <motion.div
          initial={{
            width: 168,
          }}
          animate={{
            width: isExpanded ? 248 : 168,
            height: isExpanded ? bounds.height : 36,
          }}
          className={cn(
            'overflow-hidden border border-border-strong bg-card shadow-subtle',
            isExpanded ? 'rounded-lg shadow-medium' : 'rounded-md',
          )}
        >
          <div ref={ref} className="">
            <AnimatePresence mode="popLayout" initial={false}>
              {!isExpanded ? (
                <motion.button
                  type="button"
                  key="collapsed"
                  aria-expanded={false}
                  className="flex h-[34px] w-full items-center justify-center gap-2 rounded-md px-3 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => setIsExpanded(true)}
                  initial={{ opacity: 0, filter: 'blur(4px)' }}
                  animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, filter: 'blur(4px)' }}
                >
                  <QrCode className="size-4" strokeWidth={1.75} />
                  <span>{buttonLabel}</span>
                </motion.button>
              ) : (
                <motion.div
                  key="expanded"
                  className="flex flex-col items-center gap-2 p-3 text-foreground"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{
                    opacity: 0,
                    transition: {
                      duration: 0.2,
                      ease: 'easeOut',
                    },
                  }}
                >
                  <motion.div
                    className="flex h-[220px] w-[220px] items-center justify-center rounded-md border border-border bg-card p-3 text-foreground dark:bg-foreground dark:text-background"
                    initial={{ opacity: 0, y: 24, scale: 1.04 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                  >
                    <QRCodeSVG
                      value={value}
                      size={200}
                      level="H"
                      fgColor="currentColor"
                      bgColor="transparent"
                      className="h-full w-full"
                    />
                  </motion.div>

                  <div className="flex w-full items-center gap-2">
                    <motion.button
                      type="button"
                      className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border border-border-strong bg-card text-sm font-medium shadow-subtle transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                      onClick={() => {
                        copyText(value)
                          .then(() => {
                            setIsCopied(true);
                            onCopy?.();
                          })
                          .catch(() => {
                            notify.error("Couldn't copy the link", undefined, {
                              description:
                                "Your browser blocked clipboard access. Scan the QR code instead, or copy the link by hand.",
                            });
                          });
                      }}
                      layout
                    >
                      <motion.span layout className="grid place-items-center">
                        <Link className="size-4" strokeWidth={1.75} />
                      </motion.span>
                      <AnimatedText
                        from="Copy"
                        to="Copied"
                        isCopied={isCopied}
                      />
                      <motion.span layout>link</motion.span>
                    </motion.button>

                    <button
                      type="button"
                      aria-label="Hide QR code"
                      className="grid size-8 place-items-center rounded-md border border-border-strong bg-card text-muted-foreground shadow-subtle transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                      onClick={() => {
                        setIsExpanded(false);
                        setIsCopied(false);
                      }}
                    >
                      <X className="size-4" strokeWidth={1.75} />
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      </MotionConfig>
    </div>
  );
};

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
          const displayChar = char === ' ' ? '\u00A0' : char;

          return (
            <motion.span
              key={char + index}
              layout
              initial={{ opacity: 0, y: 5, scale: 0.7 }}
              animate={{
                opacity: 1,
                y: 0,
                scale: 1,
                transition: {
                  type: 'spring',
                  stiffness: 200,
                  damping: 20,
                  delay: 0.03 * index,
                },
              }}
              exit={{ opacity: 0, y: -5, scale: 0.7 }}
            >
              {displayChar}
            </motion.span>
          );
        })}
      </AnimatePresence>
    </span>
  );
};
