/**
 * One definition of "what you can do to a file", shared by the table and
 * grid views so both offer the same verbs, icons, labels and order.
 * See DESIGN.md "UX patterns: progressive disclosure".
 */
import type { ComponentType } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ActionIcon } from "@/components/icons/actions";
import { cn } from "@/lib/utils";

export interface FileItem {
  name: string;
  size: string;
  isDir: boolean;
  modTime: string;
  path?: string;
  isStarred?: boolean;
}

/** Callbacks the page provides; views never talk to the API directly. */
export interface FileActions {
  /** Folder → navigate, file → preview panel. */
  open: (file: FileItem) => void;
  download: (file: FileItem) => void;
  share: (file: FileItem) => void;
  rename: (file: FileItem) => void;
  move: (file: FileItem) => void;
  copy: (file: FileItem) => void;
  toggleStar: (file: FileItem) => void;
  requestDelete: (file: FileItem) => void;
}

/** Row/tile actions stay hidden until hover or keyboard focus (always shown on touch). */
export const REVEAL_ON_HOVER =
  "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 touch-visible";

interface FileActionsMenuProps {
  file: FileItem;
  isStarred: boolean;
  actions: FileActions;
  align?: "start" | "end";
  className?: string;
  size?: "icon" | "icon-sm";
  onOpenChange?: (open: boolean) => void;
}

/** The `more` menu: everything you can do to one entry, destructive last. */
export function FileActionsMenu({
  file,
  isStarred,
  actions,
  align = "end",
  className,
  size = "icon-sm",
  onOpenChange,
}: FileActionsMenuProps) {
  const label = `More actions for ${file.name}`;
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <AnimateIcon animateOnHover asChild>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            title="More actions"
            className={className}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <ActionIcon.more size={16} />
          </Button>
        </DropdownMenuTrigger>
      </AnimateIcon>
      <DropdownMenuContent align={align} className="min-w-48" onClick={(e) => e.stopPropagation()}>
        {file.isDir ? (
          <DropdownMenuItem onSelect={() => actions.open(file)}>
            <ActionIcon.open size={16} />
            Open
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => actions.open(file)}>
            <ActionIcon.preview size={16} />
            Preview
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => actions.download(file)}>
          <ActionIcon.download size={16} />
          {file.isDir ? "Download as zip" : "Download"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.share(file)}>
          <ActionIcon.share size={16} />
          Share…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.toggleStar(file)}>
          <ActionIcon.star size={16} className={cn(isStarred && "fill-current text-primary")} />
          {isStarred ? "Remove star" : "Star"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => actions.rename(file)}>
          <ActionIcon.rename size={16} />
          Rename…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.move(file)}>
          <ActionIcon.move size={16} />
          Move to…
        </DropdownMenuItem>
        {!file.isDir && (
          <DropdownMenuItem onSelect={() => actions.copy(file)}>
            <ActionIcon.copy size={16} />
            Make a copy…
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => actions.requestDelete(file)}
          className="text-destructive focus:bg-destructive/10 focus:text-destructive"
        >
          <ActionIcon.delete size={16} />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Small ghost icon button for the 1–2 inline row actions. */
export function InlineAction({
  label,
  icon: Icon,
  onClick,
  className,
}: {
  label: string;
  icon: ComponentType<{ size?: number }>;
  onClick: () => void;
  className?: string;
}) {
  return (
    <AnimateIcon animateOnHover asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        title={label}
        className={className}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <Icon size={16} />
      </Button>
    </AnimateIcon>
  );
}
