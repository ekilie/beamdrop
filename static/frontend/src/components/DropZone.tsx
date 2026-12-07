import { useCallback, useRef, useState } from "react";
import { ActionIcon } from "@/components/icons/actions";
import { cn } from "@/lib/utils";
import { displayPath } from "@/lib/filePath";

interface DropZoneProps {
  onDrop: (files: File[]) => void;
  className?: string;
  children?: React.ReactNode;
  /** Folder the files will land in, shown in the overlay. */
  currentPath?: string;
  disabled?: boolean;
}

const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Wraps the file browser and shows a quiet overlay while files are dragged
 * over it. Uses an enter/leave depth counter so moving across child
 * elements doesn't make the overlay flicker, and ignores in-page drags of
 * text or links.
 */
export const DropZone: React.FC<DropZoneProps> = ({ onDrop, className, children, currentPath = ".", disabled }) => {
  const [isDragging, setIsDragging] = useState(false);
  const depth = useRef(0);

  const handleDragEnter = useCallback(
    (e: React.DragEvent) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      setIsDragging(true);
    },
    [disabled],
  );

  const handleDragLeave = useCallback(
    (e: React.DragEvent) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setIsDragging(false);
    },
    [disabled],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    [disabled],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setIsDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) onDrop(files);
    },
    [onDrop, disabled],
  );

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={cn("relative", className)}
    >
      {children}

      {isDragging && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-2 z-50 grid animate-fade-in place-items-center rounded-xl border-2 border-dashed border-primary bg-background/85 backdrop-blur-[2px]"
        >
          <div className="flex flex-col items-center gap-3 text-center">
            <span className="grid size-12 place-items-center rounded-lg bg-primary-soft text-primary shadow-subtle">
              <ActionIcon.upload size={24} animate loop />
            </span>
            <div className="space-y-1">
              <p className="font-display text-lg font-semibold text-foreground">Drop to upload</p>
              <p className="text-sm text-muted-foreground">
                Files go to <span className="font-mono text-foreground">{displayPath(currentPath)}</span>
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
