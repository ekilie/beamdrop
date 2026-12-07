import { useEffect, useState } from "react";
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
import { displayPath, joinPath, validateEntryName } from "@/lib/filePath";

interface CreateFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentPath: string;
  /** Optional extra hook after the folder exists; the listing refreshes itself. */
  onSuccess?: () => void;
  /** Names already in the folder, for a fast duplicate check. */
  existingNames?: string[];
}

export function CreateFolderDialog({
  open,
  onOpenChange,
  currentPath,
  onSuccess,
  existingNames = [],
}: CreateFolderDialogProps) {
  const queryClient = useQueryClient();
  const [folderName, setFolderName] = useState("");
  const [touched, setTouched] = useState(false);
  /** The server's reason for refusing this name, shown under the field until it changes. */
  const [serverError, setServerError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (name: string) => api("/mkdir", { method: "POST", json: { dirPath: joinPath(currentPath, name) } }),
    onSuccess: (_data, name) => {
      notify.success(`Created folder ${name}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.files.all });
      onOpenChange(false);
      onSuccess?.();
    },
    onError: (err, name) => {
      const kind = toApiError(err).kind;
      // Name problems belong next to the name; the dialog stays open to fix it.
      if (kind === "conflict" || kind === "validation" || kind === "permission") setServerError(describeError(err));
      else notify.error(`Couldn't create folder ${name}`, err);
    },
  });
  const isCreating = create.isPending;

  useEffect(() => {
    if (open) {
      setFolderName("");
      setTouched(false);
      setServerError(null);
    }
  }, [open]);

  const trimmed = folderName.trim();
  const error =
    validateEntryName(folderName) ??
    (existingNames.includes(trimmed) ? "Something with that name already exists here." : null);
  const showError = touched && trimmed !== "" && error;
  const fieldError = showError ? error : serverError;

  const handleCreate = (e?: React.FormEvent) => {
    e?.preventDefault();
    setTouched(true);
    if (error || isCreating) return;
    setServerError(null);
    create.mutate(trimmed);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isCreating && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleCreate} noValidate>
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              Creates a folder in <span className="font-mono text-foreground">{displayPath(currentPath)}</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-5">
            <Label htmlFor="folderName">Name</Label>
            <Input
              id="folderName"
              value={folderName}
              onChange={(e) => {
                setFolderName(e.target.value);
                setTouched(true);
                setServerError(null);
              }}
              placeholder="e.g. Documents"
              className="font-mono"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!fieldError}
              aria-describedby={fieldError ? "folderName-error" : undefined}
            />
            {fieldError && (
              <p id="folderName-error" className="text-xs text-destructive" role="alert">
                {fieldError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={isCreating}>
              Cancel
            </Button>
            <Button type="submit" disabled={isCreating || !!error || !!serverError}>
              {isCreating ? "Creating…" : "Create folder"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
