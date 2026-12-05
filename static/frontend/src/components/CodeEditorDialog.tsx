import React, { useState } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ActionIcon } from "@/components/icons/actions";
import { CodeEditor } from "./CodeEditor";

interface CodeEditorDialogProps {
  currentPath?: string;
  initialFileName?: string;
  initialContent?: string;
  onSaveSuccess?: () => void;
  /** A single element (e.g. a Button) used as the dialog trigger. */
  triggerButton?: React.ReactNode;
  mode?: "create" | "edit";
  /**
   * Optional controlled mode (e.g. opened from a menu item). When `open` is
   * given and no `triggerButton` is passed, no trigger is rendered.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function CodeEditorDialog({
  currentPath = ".",
  initialFileName = "",
  initialContent = "",
  onSaveSuccess,
  triggerButton,
  mode = "create",
  open: openProp,
  onOpenChange,
}: CodeEditorDialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : uncontrolledOpen;

  const setOpen = (next: boolean) => {
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  const handleSave = () => {
    setOpen(false);
    onSaveSuccess?.();
  };

  const label = mode === "create" ? "New file" : "Edit";
  const Icon = mode === "create" ? ActionIcon.newFile : ActionIcon.edit;

  // AnimateIcon wraps the Radix trigger (not the other way round) so both Slots merge cleanly.
  const trigger = triggerButton ? (
    <DialogTrigger asChild>{triggerButton}</DialogTrigger>
  ) : isControlled ? null : (
    <AnimateIcon animateOnHover asChild>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          title={mode === "create" ? "New file" : "Edit file"}
          aria-label={mode === "create" ? "New file" : "Edit file"}
        >
          <Icon size={16} />
          <span className="hidden lg:inline">{label}</span>
        </Button>
      </DialogTrigger>
    </AnimateIcon>
  );

  const location =
    currentPath === "." ? "/" : `/${currentPath.replace(/^\.?\/*/, "")}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger}
      <DialogContent className="flex h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0 sm:h-[88vh] sm:p-0">
        <DialogHeader className="flex-row items-baseline gap-2 space-y-0 border-b px-4 py-3 pr-14 sm:px-5">
          <DialogTitle className="font-sans text-base font-semibold tracking-normal">
            {mode === "create" ? "New file" : "Edit file"}
          </DialogTitle>
          <DialogDescription className="min-w-0 truncate font-mono text-xs">
            in {location}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden">
          <CodeEditor
            initialFileName={initialFileName}
            initialContent={initialContent}
            currentPath={currentPath}
            onSave={handleSave}
            onClose={() => setOpen(false)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
