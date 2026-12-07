import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { api } from "@/lib/api/client";
import { toApiError } from "@/lib/api/errors";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { joinPath, validateEntryName } from "@/lib/filePath";

interface RenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  currentPath: string;
  /** Optional extra hook after the rename; the listing refreshes itself. */
  onSuccess?: () => void;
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
  /** The server's reason for refusing this name, shown under the field until it changes. */
  const [serverError, setServerError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setNewName(fileName);
      setServerError(null);
    }
  }, [open, fileName]);

  const queryClient = useQueryClient();
  const rename = useMutation({
    mutationFn: (name: string) =>
      api("/rename", { method: "POST", json: { oldPath: joinPath(currentPath, fileName), newName: name } }),
    onSuccess: (_data, name) => {
      notify.success(`Renamed to ${name}`);
      // Everything keyed by path (listing, stars, search) may now be stale.
      void queryClient.invalidateQueries({ queryKey: queryKeys.files.all });
      onOpenChange(false);
      onSuccess?.();
    },
    onError: (err) => {
      const kind = toApiError(err).kind;
      // Name problems belong next to the name; the dialog stays open to fix it.
      if (kind === "conflict" || kind === "validation" || kind === "permission") setServerError(describeError(err));
      else notify.error(`Couldn't rename ${fileName}`, err);
    },
  });
  const isRenaming = rename.isPending;

  const trimmed = newName.trim();
  const unchanged = trimmed === fileName;
  const localError =
    validateEntryName(newName) ??
    (!unchanged && existingNames.includes(trimmed) ? "Something with that name already exists here." : null);
  const error = localError ?? serverError;

  // Select the stem (not the extension) so typing replaces just the name.
  const selectStem = () => {
    const el = inputRef.current;
    if (!el) return;
    const dot = isDir ? -1 : fileName.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : fileName.length);
  };

  const handleRename = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (error || isRenaming) return;
    if (unchanged) {
      onOpenChange(false);
      return;
    }
    setServerError(null);
    rename.mutate(trimmed);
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
              onChange={(e) => {
                setNewName(e.target.value);
                setServerError(null);
              }}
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
