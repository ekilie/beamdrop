import { useEffect, useMemo, useState } from "react";
import { ChevronRight, CornerLeftUp, Folder, Home } from "lucide-react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { readErrorMessage } from "@/lib/utils";
import {
  dirname,
  displayPath,
  getPathSegments,
  joinPath,
  normalizeFilePath,
  validateRelativePath,
} from "@/lib/filePath";

interface MoveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Single entry (kept for compatibility). Ignored when `fileNames` is set. */
  fileName?: string;
  /** One or more entries in `currentPath` to move/copy. */
  fileNames?: string[];
  currentPath: string;
  onSuccess: () => void;
  mode: "move" | "copy";
}

interface FolderEntry {
  name: string;
  isDir: boolean;
}

/**
 * Move (or copy) entries into another folder. The destination is picked by
 * browsing folders inline; the path field stays editable for power users.
 * Enter submits.
 */
export function MoveDialog({
  open,
  onOpenChange,
  fileName,
  fileNames,
  currentPath,
  onSuccess,
  mode,
}: MoveDialogProps) {
  const names = useMemo(
    () => (fileNames && fileNames.length > 0 ? fileNames : fileName ? [fileName] : []),
    [fileNames, fileName],
  );
  const [target, setTarget] = useState(currentPath);
  const [browsePath, setBrowsePath] = useState(currentPath);
  const [folders, setFolders] = useState<string[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  useEffect(() => {
    if (open) {
      setTarget(currentPath);
      setBrowsePath(currentPath);
    }
  }, [open, currentPath]);

  // List sub-folders of the folder being browsed.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingFolders(true);
    fetch(`/files?path=${encodeURIComponent(browsePath)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: FolderEntry[] | null) => {
        if (cancelled) return;
        setFolders(
          (list ?? [])
            .filter((f) => f.isDir && !f.name.startsWith("."))
            .map((f) => f.name)
            .sort((a, b) => a.localeCompare(b)),
        );
      })
      .catch(() => !cancelled && setFolders([]))
      .finally(() => !cancelled && setLoadingFolders(false));
    return () => {
      cancelled = true;
    };
  }, [open, browsePath]);

  const sources = names.map((n) => joinPath(currentPath, n));
  const normalizedTarget = normalizeFilePath(target);
  const pathError = validateRelativePath(target);
  const intoItself = sources.some(
    (s) => normalizedTarget === s || normalizedTarget.startsWith(`${s}/`),
  );
  const sameFolder = mode === "move" && normalizedTarget === currentPath;
  const error =
    pathError ??
    (intoItself ? "A folder can't go inside itself." : sameFolder ? "Pick a different folder." : null);

  const browse = (path: string) => {
    setBrowsePath(path);
    setTarget(path);
  };

  const handleProcess = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (error || isProcessing || names.length === 0) return;

    setIsProcessing(true);
    const endpoint = mode === "move" ? "/move" : "/copy";
    let ok = 0;
    let lastError = "";
    for (const sourcePath of sources) {
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sourcePath, targetPath: normalizedTarget }),
        });
        if (response.ok) ok++;
        else lastError = await readErrorMessage(response, `Failed to ${mode}.`);
      } catch {
        lastError = "Check your connection and try again.";
      }
    }
    setIsProcessing(false);

    const verb = mode === "move" ? "Moved" : "Copied";
    if (ok === sources.length) {
      toast({
        title: names.length === 1 ? verb : `${verb} ${ok} items`,
        description: `${names.length === 1 ? names[0] : `${ok} items`} → ${displayPath(normalizedTarget)}`,
      });
      onOpenChange(false);
    } else {
      toast({
        title: ok > 0 ? `${verb} ${ok} of ${sources.length}` : `Couldn't ${mode}`,
        description: lastError,
        variant: "destructive",
      });
      if (ok > 0) onOpenChange(false);
    }
    if (ok > 0) onSuccess();
  };

  const subject = names.length === 1 ? names[0] : `${names.length} items`;
  const crumbs = getPathSegments(browsePath);

  return (
    <Dialog open={open} onOpenChange={(next) => !isProcessing && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={handleProcess} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>{mode === "move" ? "Move to…" : "Make a copy in…"}</DialogTitle>
            <DialogDescription className="truncate">
              {mode === "move" ? "Moving" : "Copying"} <span className="font-medium text-foreground">{subject}</span>{" "}
              from <span className="font-mono text-foreground">{displayPath(currentPath)}</span>
            </DialogDescription>
          </DialogHeader>

          {/* Folder browser */}
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-sunken/60 px-2 py-1.5 scrollbar-thin">
              <button
                type="button"
                onClick={() => browse(".")}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Root folder"
              >
                <Home className="size-3.5" strokeWidth={1.75} />
              </button>
              {crumbs.map((seg, i) => (
                <span key={`${seg}-${i}`} className="flex shrink-0 items-center gap-1">
                  <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                  <button
                    type="button"
                    onClick={() => browse(crumbs.slice(0, i + 1).join("/"))}
                    className="h-7 max-w-[10rem] truncate rounded-md px-2 font-mono text-xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {seg}
                  </button>
                </span>
              ))}
            </div>
            <ul className="scrollbar-thin max-h-56 overflow-y-auto p-1" aria-label="Folders">
              {browsePath !== "." && (
                <li>
                  <button
                    type="button"
                    onClick={() => browse(dirname(browsePath))}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <CornerLeftUp className="size-4" strokeWidth={1.75} />
                    Up one level
                  </button>
                </li>
              )}
              {loadingFolders ? (
                [0, 1, 2].map((i) => (
                  <li key={i} className="flex h-8 items-center gap-2 px-2">
                    <Skeleton className="size-4" />
                    <Skeleton className="h-3 w-32" />
                  </li>
                ))
              ) : folders.length === 0 ? (
                <li className="px-2 py-3 text-sm text-muted-foreground">No sub-folders here.</li>
              ) : (
                folders.map((name) => {
                  const path = joinPath(browsePath, name);
                  const disabled = sources.includes(path);
                  return (
                    <li key={name}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => browse(path)}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                      >
                        <Folder className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
                        <span className="truncate">{name}</span>
                        <ChevronRight className="ml-auto size-3.5 text-muted-foreground" strokeWidth={1.75} />
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="targetPath">Destination folder</Label>
            <Input
              id="targetPath"
              value={target === "." ? "" : target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="/ (root)"
              className="font-mono"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error}
              aria-describedby={error ? "targetPath-error" : undefined}
            />
            {error && (
              <p id="targetPath-error" className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={isProcessing}>
              Cancel
            </Button>
            <Button type="submit" disabled={isProcessing || !!error || names.length === 0}>
              {isProcessing
                ? mode === "move"
                  ? "Moving…"
                  : "Copying…"
                : mode === "move"
                  ? "Move here"
                  : "Copy here"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
