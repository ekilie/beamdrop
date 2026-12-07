import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/hooks/use-toast";
import { readErrorMessage } from "@/lib/utils";
import { joinPath, validateEntryName } from "@/lib/filePath";

interface RenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  currentPath: string;
  onSuccess: () => void;
  /** Sibling names, for a fast duplicate check. */
  existingNames?: string[];
  isDir?: boolean;
}

export function RenameDialog({
  open,
  onOpenChange,
  fileName,
  currentPath,
  onSuccess,
  existingNames = [],
  isDir = false,
}: RenameDialogProps) {
  const [newName, setNewName] = useState(fileName);
  const [isRenaming, setIsRenaming] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setNewName(fileName);
  }, [open, fileName]);

  const trimmed = newName.trim();
  const unchanged = trimmed === fileName;
  const error =
    validateEntryName(newName) ??
    (!unchanged && existingNames.includes(trimmed) ? "Something with that name already exists here." : null);

  // Select the stem (not the extension) so typing replaces just the name.
  const selectStem = () => {
    const el = inputRef.current;
    if (!el) return;
    const dot = isDir ? -1 : fileName.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : fileName.length);
  };

  const handleRename = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (error || isRenaming) return;
    if (unchanged) {
      onOpenChange(false);
      return;
    }

    setIsRenaming(true);
    try {
      const response = await fetch("/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPath: joinPath(currentPath, fileName), newName: trimmed }),
      });

      if (response.ok) {
        toast({ title: "Renamed", description: `${fileName} → ${trimmed}` });
        onOpenChange(false);
        onSuccess();
      } else {
        toast({
          title: "Couldn't rename",
          description: await readErrorMessage(response, "Failed to rename."),
          variant: "destructive",
        });
      }
    } catch {
      toast({ title: "Couldn't rename", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setIsRenaming(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isRenaming && onOpenChange(next)}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          selectStem();
        }}
      >
        <form onSubmit={handleRename} noValidate>
          <DialogHeader>
            <DialogTitle>Rename</DialogTitle>
            <DialogDescription className="truncate">
              Renaming <span className="font-medium text-foreground">{fileName}</span>
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-5">
            <Label htmlFor="newName">New name</Label>
            <Input
              ref={inputRef}
              id="newName"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error && trimmed !== ""}
              aria-describedby={error ? "newName-error" : undefined}
            />
            {error && trimmed !== "" && (
              <p id="newName-error" className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={isRenaming}>
              Cancel
            </Button>
            <Button type="submit" disabled={isRenaming || !!error || unchanged}>
              {isRenaming ? "Renaming…" : "Rename"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
