import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { api } from "@/lib/api/client";
import { toApiError } from "@/lib/api/errors";
import { describeError, describeFailures, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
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
  /** Optional extra hook after at least one entry moved; listings refresh themselves. */
  onSuccess?: () => void;
  mode: "move" | "copy";
}

interface FolderEntry {
  name: string;
  isDir: boolean;
}

interface Failure {
  name: string;
  error: unknown;
}

/** "a.txt: reason" for one failure, "a.txt, b.txt and 2 more: reason" for several. */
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
  /** The server's reason for refusing the destination, shown under the field until it changes. */
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTarget(currentPath);
      setBrowsePath(currentPath);
      setServerError(null);
    }
  }, [open, currentPath]);

  // Sub-folders of the folder being browsed. Shares the cache with the main
  // listing, so browsing to a folder you've already seen is instant.
  const foldersQuery = useQuery({
    queryKey: queryKeys.files.list(browsePath),
    queryFn: async ({ signal }) =>
      (await api<FolderEntry[] | null>(`/files?path=${encodeURIComponent(browsePath)}`, { signal })) ?? [],
    enabled: open,
    // Same key as the page's listing; keep its meta so its background-refresh toast still applies.
    meta: { errorTitle: "Couldn't refresh this folder" },
    select: (list) =>
      list
        .filter((f) => f.isDir && !f.name.startsWith("."))
        .map((f) => f.name)
        .sort((a, b) => a.localeCompare(b)),
  });
  const folders = foldersQuery.data ?? [];
  const loadingFolders = foldersQuery.isPending || (!foldersQuery.data && foldersQuery.isFetching);
  const foldersError = !foldersQuery.data && foldersQuery.isError && !foldersQuery.isFetching ? foldersQuery.error : null;

  const sources = names.map((n) => joinPath(currentPath, n));
  const normalizedTarget = normalizeFilePath(target);
  const pathError = validateRelativePath(target);
  const intoItself = sources.some(
    (s) => normalizedTarget === s || normalizedTarget.startsWith(`${s}/`),
  );
  const sameFolder = mode === "move" && normalizedTarget === currentPath;
  const error =
    pathError ??
    (intoItself ? "A folder can't go inside itself." : sameFolder ? "Pick a different folder." : null) ??
    serverError;

  const browse = (path: string) => {
    setBrowsePath(path);
    setTarget(path);
    setServerError(null);
  };

  const queryClient = useQueryClient();
  const process = useMutation({
    // One request per entry so a single failure doesn't sink the rest.
    mutationFn: async ({ sources, targetPath }: { names: string[]; sources: string[]; targetPath: string }) => {
      const endpoint = mode === "move" ? "/move" : "/copy";
      const errors: unknown[] = [];
      for (const sourcePath of sources) {
        try {
          await api(endpoint, { method: "POST", json: { sourcePath, targetPath } });
          errors.push(null);
        } catch (error) {
          errors.push(error);
          // Signed out: every further request would fail the same way.
          if (toApiError(error).kind === "session") break;
        }
      }
      return errors;
    },
    onSuccess: (errors, { names: moved, targetPath }) => {
      const failures: Failure[] = errors.flatMap((error, i) => (error ? [{ name: moved[i], error }] : []));
      const ok = errors.length - failures.length;
      const verb = mode === "move" ? "Moved" : "Copied";
      const where = displayPath(targetPath);

      if (ok > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.files.all });
        onSuccess?.();
      }

      if (failures.length === 0) {
        notify.success(moved.length === 1 ? `${verb} ${moved[0]} to ${where}` : `${verb} ${ok} items to ${where}`);
        onOpenChange(false);
        return;
      }
      if (failures.some((f) => toApiError(f.error).kind === "session")) {
        // The auth context announces the expired session and signs out.
        return;
      }
      if (ok > 0) {
        notify.warning(`${verb} ${ok} of ${moved.length} items to ${where}`, {
          description: `Couldn't ${mode} ${describeFailures(failures)}`,
        });
        onOpenChange(false);
        return;
      }
      // Nothing moved: the dialog stays open. A refused destination is shown
      // under the destination field; anything else gets a toast.
      const kind = toApiError(failures[0].error).kind;
      if (kind === "validation" || kind === "conflict") {
        setServerError(describeError(failures[0].error));
      } else {
        notify.error(
          moved.length === 1 ? `Couldn't ${mode} ${moved[0]}` : `Couldn't ${mode} ${moved.length} items`,
          failures[0].error,
          failures.length > 1 ? { description: describeFailures(failures) } : {},
        );
      }
    },
  });
  const isProcessing = process.isPending;

  const handleProcess = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (error || isProcessing || names.length === 0) return;
    setServerError(null);
    process.mutate({ names, sources, targetPath: normalizedTarget });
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
              ) : foldersError ? (
                <li className="flex items-center gap-2 px-2 py-3 text-sm text-destructive" role="alert">
                  <span className="flex-1">Couldn't load folders. {describeError(foldersError)}</span>
                  <Button type="button" variant="outline" size="sm" onClick={() => void foldersQuery.refetch()}>
                    Try again
                  </Button>
                </li>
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
              onChange={(e) => {
                setTarget(e.target.value);
                setServerError(null);
              }}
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
