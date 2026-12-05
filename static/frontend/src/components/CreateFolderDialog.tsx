import { useEffect, useState } from "react";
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
import { displayPath, joinPath, validateEntryName } from "@/lib/filePath";

interface CreateFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentPath: string;
  onSuccess: () => void;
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
  const [folderName, setFolderName] = useState("");
  const [touched, setTouched] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  useEffect(() => {
    if (open) {
      setFolderName("");
      setTouched(false);
    }
  }, [open]);

  const trimmed = folderName.trim();
  const error =
    validateEntryName(folderName) ??
    (existingNames.includes(trimmed) ? "Something with that name already exists here." : null);
  const showError = touched && trimmed !== "" && error;

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setTouched(true);
    if (error || isCreating) return;

    setIsCreating(true);
    try {
      const response = await fetch("/mkdir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dirPath: joinPath(currentPath, trimmed) }),
      });

      if (response.ok) {
        toast({ title: "Folder created", description: `${trimmed} is ready.` });
        onOpenChange(false);
        onSuccess();
      } else {
        toast({
          title: "Couldn't create folder",
          description: await readErrorMessage(response, "Failed to create folder."),
          variant: "destructive",
        });
      }
    } catch {
      toast({ title: "Couldn't create folder", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setIsCreating(false);
    }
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
              }}
              placeholder="e.g. Documents"
              className="font-mono"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!showError}
              aria-describedby={showError ? "folderName-error" : undefined}
            />
            {showError && (
              <p id="folderName-error" className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={isCreating}>
              Cancel
            </Button>
            <Button type="submit" disabled={isCreating || !!error}>
              {isCreating ? "Creating…" : "Create folder"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
