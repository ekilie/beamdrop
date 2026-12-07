import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { AnimateIcon } from "@animate-ui/react/icons";
import { CornerLeftUp, Folder, LayoutGrid, Rows3, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { toApiError } from "@/lib/api/errors";
import { describeError, describeFailures, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { useSettings } from "@/context/settings";
import Footer from "@/components/Footer";
import FileTable, { type SortField, type SortOrder } from "@/components/FileTable";
import { FileGridView } from "@/components/FileGridView";
import { BreadcrumbNav } from "@/components/BreadcrumbNav";
import { FilePreview } from "@/components/FilePreview";
import { EmptyState } from "@/components/EmptyState";
import { DropZone } from "@/components/DropZone";
import { FileUploadDialog } from "@/components/FileUploadDialog";
import { uploadFileXHR } from "@/components/FileUploadModule";
import { CreateFolderDialog } from "@/components/CreateFolderDialog";
import { RenameDialog } from "@/components/RenameDialog";
import { MoveDialog } from "@/components/MoveDialog";
import { ShareLinkDialog } from "@/components/ShareLinkDialog";
import { AdvancedSearch } from "@/components/AdvancedSearch";
import { CodeEditorDialog } from "@/components/CodeEditorDialog";
import type { FileActions, FileItem } from "@/components/FileActionsMenu";
import { ActionIcon, StatusIcon } from "@/components/icons/actions";
import { ContinuousTabs } from "@/components/watermelon/continuous-tabs";
import SplitButton from "@/components/watermelon/split-button";
import { CommandSearch, type CommandItem } from "@/components/watermelon/command-search";
import { cn, getFileIcon, parseModTime, parseSize } from "@/lib/utils";
import { dirname, displayPath, downloadUrl, joinPath, normalizeFilePath } from "@/lib/filePath";

export type { FileItem };

interface StarredEntry {
  filePath: string;
}

const NO_FILES: FileItem[] = [];

/** "a.txt: reason" for one failure, "a.txt, b.txt and 2 more: reason" for several. */
type ViewMode = "table" | "grid";
const isViewMode = (v: string): v is ViewMode => v === "table" || v === "grid";

const NEW_OPTIONS = [
  { label: "Upload files", icon: <ActionIcon.upload /> },
  { label: "New folder", icon: <ActionIcon.newFolder /> },
  { label: "New file", icon: <ActionIcon.newFile /> },
];

const isEditableTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']");
};

/** True while a dialog, sheet or menu owns the keyboard. */
const overlayOpen = () =>
  !!document.querySelector(
    "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open'], [role='menu'][data-state='open']",
  );

function triggerDownload(path: string, name: string) {
  const link = document.createElement("a");
  link.href = downloadUrl(path);
  link.download = name;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

const Index = () => {
  const navigate = useNavigate();
  const { path: searchPath } = useSearch({ from: "/_authenticated/" });
  const currentPath = normalizeFilePath(searchPath);
  const { showHiddenFiles, setShowHiddenFiles } = useSettings();

  /* ------------------------------ data ------------------------------ */

  const queryClient = useQueryClient();

  const filesQuery = useQuery({
    queryKey: queryKeys.files.list(currentPath),
    queryFn: async ({ signal }) =>
      (await api<FileItem[] | null>(`/files?path=${encodeURIComponent(currentPath)}`, { signal })) ?? [],
    // First-load failures render inline below; this only toasts when a
    // background refetch fails while the listing is already on screen.
    meta: { errorTitle: "Couldn't refresh this folder" },
  });
  const files = filesQuery.data ?? NO_FILES;
  // Skeletons on first load, and while "Try again" re-runs a failed first load.
  const isLoading = filesQuery.isPending || (!filesQuery.data && filesQuery.isFetching);
  const loadError = !filesQuery.data && filesQuery.isError && !filesQuery.isFetching ? filesQuery.error : null;

  // Stars are decoration for browsing: if they fail to load the list still
  // works, so this query has no error UI (and no toast) on purpose.
  const starredQuery = useQuery({
    queryKey: queryKeys.files.starred,
    queryFn: async ({ signal }) => (await api<{ starred?: StarredEntry[] | null }>("/starred", { signal })).starred ?? [],
  });
  const starredFiles = useMemo(
    () => new Set((starredQuery.data ?? []).map((item) => item.filePath)),
    [starredQuery.data],
  );

  /** Refetch everything file-shaped that is on screen (listing, stars, search). */
  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: queryKeys.files.all }),
    [queryClient],
  );

  /* --------------------------- view state --------------------------- */

  const [viewMode, setViewMode] = usePersistedState<ViewMode>("beamdrop-view-mode", "table", isViewMode);
  const [searchTerm, setSearchTerm] = useState("");
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortOrder, setSortOrder] = useState<SortOrder>("asc");
  const filterRef = useRef<HTMLInputElement>(null);

  const handleSort = (field: SortField) => {
    if (sortField === field) setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    else {
      setSortField(field);
      setSortOrder(field === "modTime" ? "desc" : "asc");
    }
  };

  const hiddenCount = useMemo(() => files.filter((f) => f.name.startsWith(".")).length, [files]);

  const visibleFiles = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const list = files.filter(
      (f) => (showHiddenFiles || !f.name.startsWith(".")) && (!term || f.name.toLowerCase().includes(term)),
    );
    return list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1; // folders first, always
      let cmp = 0;
      if (sortField === "size" && !a.isDir) cmp = parseSize(a.size) - parseSize(b.size);
      else if (sortField === "modTime") cmp = parseModTime(a.modTime).getTime() - parseModTime(b.modTime).getTime();
      if (cmp === 0) cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      return sortOrder === "asc" ? cmp : -cmp;
    });
  }, [files, searchTerm, showHiddenFiles, sortField, sortOrder]);

  /* --------------------------- selection ---------------------------- */

  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const anchorRef = useRef<string | null>(null);

  const clearSelection = useCallback(() => setSelectedFiles(new Set()), []);

  const toggleFileSelection = (fileName: string, range = false) => {
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      const anchor = anchorRef.current;
      if (range && anchor && anchor !== fileName) {
        const names = visibleFiles.map((f) => f.name);
        const [a, b] = [names.indexOf(anchor), names.indexOf(fileName)].sort((x, y) => x - y);
        if (a >= 0 && b >= 0) names.slice(a, b + 1).forEach((n) => next.add(n));
      } else if (next.has(fileName)) {
        next.delete(fileName);
      } else {
        next.add(fileName);
      }
      return next;
    });
    anchorRef.current = fileName;
  };

  const selectAllFiles = useCallback(() => {
    setSelectedFiles((prev) =>
      visibleFiles.length > 0 && visibleFiles.every((f) => prev.has(f.name))
        ? new Set()
        : new Set(visibleFiles.map((f) => f.name)),
    );
  }, [visibleFiles]);

  // Leaving a folder resets the per-folder UI.
  useEffect(() => {
    setSelectedFiles(new Set());
    setSearchTerm("");
    anchorRef.current = null;
  }, [currentPath]);

  // Drop selections that no longer exist (after delete/move/refresh/filter).
  useEffect(() => {
    setSelectedFiles((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(visibleFiles.map((f) => f.name));
      const next = new Set([...prev].filter((n) => visible.has(n)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleFiles]);

  /* ---------------------------- dialogs ----------------------------- */

  const [uploadOpen, setUploadOpen] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[] | undefined>(undefined);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FileItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<{ names: string[]; mode: "move" | "copy" } | null>(null);
  const [shareTarget, setShareTarget] = useState<FileItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string[] | null>(null);
  const [newMenuOpen, setNewMenuOpen] = useState(false);

  // Preview panel: keep the last file mounted so the close transition can finish.
  const [preview, setPreview] = useState<{ name: string; dir: string } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const openPreview = useCallback((fullPath: string) => {
    const name = fullPath.split("/").pop() ?? fullPath;
    setPreview({ name, dir: dirname(fullPath) });
    setPreviewOpen(true);
  }, []);

  const handleNavigate = useCallback(
    (path: string) => {
      const normalizedPath = normalizeFilePath(path);
      setPreviewOpen(false);
      navigate({ to: "/", search: normalizedPath === "." ? {} : { path: normalizedPath } });
    },
    [navigate],
  );

  const openUpload = () => {
    setDroppedFiles(undefined);
    setUploadOpen(true);
  };

  const handleNewOption = (name: string) => {
    if (name === "Upload files") openUpload();
    else if (name === "New folder") setNewFolderOpen(true);
    else if (name === "New file") setNewFileOpen(true);
  };

  /* ---------------------------- actions ----------------------------- */

  const pathOf = useCallback(
    (file: FileItem) => file.path || joinPath(currentPath, file.name),
    [currentPath],
  );

  const deleteMutation = useMutation({
    // One request per entry so a single failure doesn't sink the rest.
    mutationFn: async ({ names, dir }: { names: string[]; dir: string }) => {
      const failures: { name: string; error: unknown }[] = [];
      let ok = 0;
      for (const name of names) {
        try {
          await api("/trash", { method: "POST", json: { sourcePath: joinPath(dir, name) } });
          ok++;
        } catch (error) {
          failures.push({ name, error });
          // Signed out: every further request would fail the same way.
          if (toApiError(error).kind === "session") break;
        }
      }
      return { ok, failures };
    },
    onSuccess: ({ ok, failures }, { names }) => {
      if (failures.length === 0) {
        notify.success(names.length === 1 ? `Moved ${names[0]} to trash` : `Moved ${ok} items to trash`);
      } else if (failures.some((f) => toApiError(f.error).kind === "session")) {
        // The auth context announces the expired session and signs out.
      } else if (ok > 0) {
        notify.warning(`Deleted ${ok} of ${names.length} items`, {
          description: `Couldn't delete ${describeFailures(failures)}`,
        });
      } else {
        notify.error(
          names.length === 1 ? `Couldn't delete ${names[0]}` : `Couldn't delete ${names.length} items`,
          failures[0].error,
          { retry: () => deleteEntries(names) },
        );
      }
      if (ok > 0) {
        const failed = new Set(failures.map((f) => f.name));
        setSelectedFiles((prev) => {
          const next = new Set(prev);
          names.forEach((n) => !failed.has(n) && next.delete(n));
          return next;
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.files.all });
      }
    },
  });

  const deleteEntries = (names: string[]) => deleteMutation.mutate({ names, dir: currentPath });

  const setStarLocally = (dir: string, filePath: string, starred: boolean) => {
    queryClient.setQueryData<StarredEntry[]>(queryKeys.files.starred, (prev = []) =>
      starred
        ? prev.some((s) => s.filePath === filePath)
          ? prev
          : [...prev, { filePath }]
        : prev.filter((s) => s.filePath !== filePath),
    );
    queryClient.setQueryData<FileItem[]>(queryKeys.files.list(dir), (prev) =>
      prev?.map((f) => ((f.path || joinPath(dir, f.name)) === filePath ? { ...f, isStarred: starred } : f)),
    );
  };

  const starMutation = useMutation({
    mutationFn: ({ filePath }: { file: FileItem; filePath: string; dir: string; wasStarred: boolean }) =>
      api<{ starred?: string | boolean }>("/star", { method: "POST", json: { filePath } }),
    onMutate: async ({ filePath, dir, wasStarred }) => {
      // Don't let an in-flight refetch overwrite the optimistic star.
      await queryClient.cancelQueries({ queryKey: queryKeys.files.starred });
      setStarLocally(dir, filePath, !wasStarred);
    },
    onSuccess: (result, { file, filePath, dir }) => {
      const isStarred = result?.starred === "true" || result?.starred === true;
      setStarLocally(dir, filePath, isStarred);
      notify.success(isStarred ? `Starred ${file.name}` : `Removed the star from ${file.name}`);
    },
    onError: (error, { file, filePath, dir, wasStarred }) => {
      setStarLocally(dir, filePath, wasStarred);
      notify.error(wasStarred ? `Couldn't remove the star from ${file.name}` : `Couldn't star ${file.name}`, error, {
        retry: () => toggleStar(file),
      });
    },
  });

  const toggleStar = (file: FileItem) => {
    const filePath = pathOf(file);
    const wasStarred = file.isStarred ?? starredFiles.has(filePath);
    starMutation.mutate({ file, filePath, dir: currentPath, wasStarred });
  };

  const actions: FileActions = {
    open: (file) => (file.isDir ? handleNavigate(pathOf(file)) : openPreview(pathOf(file))),
    download: (file) => {
      const name = file.isDir ? `${file.name}.zip` : file.name;
      triggerDownload(pathOf(file), name);
      notify.info(`Downloading ${name}`);
    },
    share: (file) => setShareTarget(file),
    rename: (file) => setRenameTarget(file),
    move: (file) =>
      setMoveTarget({
        names: selectedFiles.has(file.name) && selectedFiles.size > 1 ? [...selectedFiles] : [file.name],
        mode: "move",
      }),
    copy: (file) => setMoveTarget({ names: [file.name], mode: "copy" }),
    toggleStar: (file) => toggleStar(file),
    // Deleting a selected row acts on the whole selection.
    requestDelete: (file) =>
      setDeleteTarget(selectedFiles.has(file.name) && selectedFiles.size > 1 ? [...selectedFiles] : [file.name]),
  };

  const batchDownload = () => {
    const byName = new Map(files.map((f) => [f.name, f]));
    let count = 0;
    for (const name of selectedFiles) {
      const file = byName.get(name);
      if (!file) continue;
      triggerDownload(pathOf(file), file.isDir ? `${name}.zip` : name);
      count++;
    }
    notify.info(count === 1 ? "Downloading 1 item" : `Downloading ${count} items`);
  };

  /* ------------------------- clipboard paste ------------------------ */

  const uploadClipboardImages = useCallback(
    (images: File[]) => {
      async function run(batch: File[]): Promise<void> {
        const results = await Promise.all(
          batch.map(async (image) => {
            const suffix =
              typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const name = image.name && image.name.trim() !== "" ? image.name : `clipboard-${suffix}.png`;
            return { name, ...(await uploadFileXHR(image, currentPath, undefined, name).promise) };
          }),
        );
        const failed = results.filter((r) => !r.ok).map((r) => ({ name: r.name, error: r.error }));
        const ok = results.length - failed.length;
        const where = displayPath(currentPath);
        if (ok > 0) refresh();

        if (failed.length === 0) {
          notify.success(ok === 1 ? `Pasted image saved to ${where}` : `${ok} pasted images saved to ${where}`, {
            description: ok === 1 ? results[0].name : undefined,
          });
        } else if (failed.some((f) => toApiError(f.error).kind === "session")) {
          // The auth context announces the expired session and signs out.
        } else if (ok > 0) {
          notify.warning(`Saved ${ok} of ${results.length} pasted images to ${where}`, {
            description: `Couldn't upload ${describeFailures(failed)}`,
          });
        } else {
          notify.error(
            batch.length === 1 ? "Couldn't upload the pasted image" : `Couldn't upload ${batch.length} pasted images`,
            failed[0].error,
            { retry: () => void run(batch) },
          );
        }
      }
      return run(images);
    },
    [currentPath, refresh],
  );

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target) || overlayOpen()) return;
      const images = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => !!file);
      if (images.length === 0) return;
      event.preventDefault();
      void uploadClipboardImages(images);
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [uploadClipboardImages]);

  /* ---------------------------- keyboard ---------------------------- */

  const keyState = useRef({ selectedFiles, searchTerm, refresh, selectAllFiles, clearSelection });
  keyState.current = { selectedFiles, searchTerm, refresh, selectAllFiles, clearSelection };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const s = keyState.current;
      const editable = isEditableTarget(e.target);
      const mod = e.metaKey || e.ctrlKey;

      // "/" or ⌘F: focus the folder filter
      if ((e.key === "/" && !mod && !editable) || (mod && !e.shiftKey && e.key.toLowerCase() === "f")) {
        if (overlayOpen()) return;
        e.preventDefault();
        filterRef.current?.focus();
        filterRef.current?.select();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        s.refresh();
        return;
      }
      if (editable || overlayOpen()) return;

      if (e.key === "Escape" && s.selectedFiles.size > 0) {
        e.preventDefault();
        s.clearSelection();
      } else if (e.key === "Escape" && s.searchTerm) {
        setSearchTerm("");
      } else if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        s.selectAllFiles();
      } else if ((e.key === "Delete" || e.key === "Backspace") && s.selectedFiles.size > 0) {
        e.preventDefault();
        setDeleteTarget([...s.selectedFiles]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /* ------------------------ command palette ------------------------- */

  const commandItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      {
        id: "search-all",
        title: "Search all folders…",
        section: "Actions",
        icon: <ActionIcon.search size={16} />,
        action: () => setSearchOpen(true),
      },
      { id: "upload", title: "Upload files", section: "Actions", icon: <ActionIcon.upload size={16} />, action: openUpload },
      {
        id: "new-folder",
        title: "New folder",
        section: "Actions",
        icon: <ActionIcon.newFolder size={16} />,
        action: () => setNewFolderOpen(true),
      },
      {
        id: "new-file",
        title: "New file",
        section: "Actions",
        icon: <ActionIcon.newFile size={16} />,
        action: () => setNewFileOpen(true),
      },
      {
        id: "view",
        title: viewMode === "table" ? "Show as grid" : "Show as list",
        section: "Actions",
        icon: viewMode === "table" ? <LayoutGrid size={16} strokeWidth={1.75} /> : <Rows3 size={16} strokeWidth={1.75} />,
        action: () => setViewMode(viewMode === "table" ? "grid" : "table"),
      },
      { id: "refresh", title: "Refresh", section: "Actions", icon: <ActionIcon.refresh size={16} />, action: refresh },
    ];
    if (currentPath !== ".") {
      items.push({
        id: "up",
        title: "Up one level",
        section: "Go to",
        icon: <CornerLeftUp size={16} strokeWidth={1.75} />,
        action: () => handleNavigate(dirname(currentPath)),
      });
    }
    visibleFiles.slice(0, 200).forEach((f) => {
      items.push({
        id: `entry:${f.name}`,
        title: f.name,
        section: f.isDir ? "Go to" : "Files here",
        icon: f.isDir ? <Folder size={16} strokeWidth={1.75} /> : getFileIcon(f.name, "size-4 text-current"),
        action: () => actions.open(f),
      });
    });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleFiles, viewMode, currentPath, refresh, handleNavigate]);

  /* ----------------------------- render ----------------------------- */

  const existingNames = useMemo(() => files.map((f) => f.name), [files]);
  const deleteSubject =
    deleteTarget && deleteTarget.length === 1 ? `“${deleteTarget[0]}”` : `${deleteTarget?.length ?? 0} items`;
  const itemCount = visibleFiles.length;

  return (
    <DropZone
      onDrop={(dropped) => {
        setDroppedFiles(dropped);
        setUploadOpen(true);
      }}
      currentPath={currentPath}
      className="flex flex-1 flex-col bg-background"
    >
      {/* Toolbar: location left; search, view, the one primary action, overflow right */}
      <div className="border-b border-border bg-background px-4 py-3 sm:px-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div
            className={cn(
              "min-w-0 flex-1 transition-opacity duration-150",
              newMenuOpen && "pointer-events-none opacity-0 lg:opacity-100 lg:pointer-events-auto",
            )}
          >
            <BreadcrumbNav currentPath={currentPath} onNavigate={handleNavigate} className="max-w-full" />
          </div>

          <div className="flex w-full items-center justify-end gap-2 lg:w-auto">
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 transition-opacity duration-150 lg:flex-none",
                newMenuOpen && "pointer-events-none opacity-0",
              )}
              aria-hidden={newMenuOpen || undefined}
            >
              <div className="hidden min-w-0 flex-1 sm:block lg:w-64 lg:flex-none">
                <CommandSearch items={commandItems} />
              </div>
              <ContinuousTabs
                aria-label="View"
                tabs={[
                  { id: "table", label: "List" },
                  { id: "grid", label: "Grid" },
                ]}
                activeId={viewMode}
                onChange={(id) => isViewMode(id) && setViewMode(id)}
              />
            </div>

            <SplitButton
              mainButton={
                <>
                  <ActionIcon.create size={16} />
                  New
                </>
              }
              buttons={NEW_OPTIONS}
              onSelect={handleNewOption}
              onOpenChange={setNewMenuOpen}
              align="end"
              className="w-20 shrink-0"
            />

            <DropdownMenu modal={false}>
              <AnimateIcon animateOnHover asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="More folder actions" title="More actions">
                    <ActionIcon.more size={16} />
                  </Button>
                </DropdownMenuTrigger>
              </AnimateIcon>
              <DropdownMenuContent align="end" className="min-w-56">
                <DropdownMenuItem onSelect={() => setSearchOpen(true)}>
                  <ActionIcon.search size={16} />
                  Search all folders…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => refresh()}>
                  <ActionIcon.refresh size={16} />
                  Refresh
                  <DropdownMenuShortcut>⌘R</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={selectAllFiles} disabled={itemCount === 0}>
                  <ActionIcon.confirm size={16} />
                  {itemCount > 0 && selectedFiles.size === itemCount ? "Clear selection" : "Select all"}
                  <DropdownMenuShortcut>⌘A</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="eyebrow">View</DropdownMenuLabel>
                <DropdownMenuCheckboxItem checked={showHiddenFiles} onCheckedChange={(v) => setShowHiddenFiles(!!v)}>
                  Show hidden files
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-2xs font-normal leading-relaxed text-muted-foreground">
                  Paste an image to upload it. Press <kbd className="font-mono">/</kbd> to filter,{" "}
                  <kbd className="font-mono">Esc</kbd> to clear the selection.
                </DropdownMenuLabel>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <main className="flex-1 px-4 py-4 sm:px-6 sm:py-6">
        {/* List header: count left, filter right */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <p className="eyebrow tabular-nums" aria-live="polite">
            {isLoading ? "Loading…" : `${itemCount} ${itemCount === 1 ? "item" : "items"}`}
            {!isLoading && !showHiddenFiles && hiddenCount > 0 && (
              <span className="normal-case tracking-normal"> · {hiddenCount} hidden</span>
            )}
          </p>
          <div className="relative w-full sm:w-64">
            <span className="pointer-events-none absolute left-2.5 top-1/2 flex -translate-y-1/2 text-muted-foreground">
              <ActionIcon.filter size={14} />
            </span>
            <Input
              ref={filterRef}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (searchTerm) setSearchTerm("");
                  else e.currentTarget.blur();
                } else if (e.key === "Enter" && visibleFiles.length === 1) {
                  actions.open(visibleFiles[0]);
                }
              }}
              placeholder="Filter this folder"
              aria-label="Filter this folder"
              aria-keyshortcuts="/"
              className="h-8 pl-8 pr-9 text-sm"
            />
            {searchTerm ? (
              <button
                type="button"
                onClick={() => setSearchTerm("")}
                className="absolute right-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Clear filter"
              >
                <X className="size-3.5" strokeWidth={1.75} />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded-sm border border-border bg-sunken px-1.5 font-mono text-2xs text-muted-foreground">
                /
              </kbd>
            )}
          </div>
        </div>

        {loadError && !isLoading ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-lg border border-destructive/25 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center"
          >
            <StatusIcon.error size={16} className="shrink-0" />
            <p className="flex-1">
              <span className="font-medium">Couldn't load this folder.</span> {describeError(loadError)}
            </p>
            <Button variant="outline" size="sm" onClick={() => void filesQuery.refetch()}>
              <ActionIcon.refresh size={14} />
              Try again
            </Button>
          </div>
        ) : !isLoading && visibleFiles.length === 0 ? (
          <EmptyState
            searchTerm={searchTerm}
            onClearSearch={() => setSearchTerm("")}
            onUploadClick={openUpload}
            hiddenCount={showHiddenFiles ? 0 : hiddenCount}
            onShowHidden={() => setShowHiddenFiles(true)}
          />
        ) : viewMode === "table" ? (
          <FileTable
            files={visibleFiles}
            isLoading={isLoading}
            currentPath={currentPath}
            starredFiles={starredFiles}
            actions={actions}
            sortField={sortField}
            sortOrder={sortOrder}
            onSort={handleSort}
            selectedFiles={selectedFiles}
            onToggleSelect={toggleFileSelection}
            onSelectAll={selectAllFiles}
          />
        ) : (
          <FileGridView
            files={visibleFiles}
            isLoading={isLoading}
            currentPath={currentPath}
            starredFiles={starredFiles}
            actions={actions}
            selectedFiles={selectedFiles}
            onToggleSelect={toggleFileSelection}
          />
        )}
      </main>

      {/* Contextual bulk bar: only exists while something is selected */}
      {selectedFiles.size > 0 && (
        <div
          role="toolbar"
          aria-label="Selection actions"
          className="fixed inset-x-0 bottom-4 z-40 mx-auto flex w-fit max-w-[calc(100vw-2rem)] animate-rise-in items-center gap-1 rounded-lg border border-border bg-popover p-1.5 pl-3 text-popover-foreground shadow-float"
        >
          <span className="mr-1 whitespace-nowrap font-mono text-xs tabular-nums text-foreground">
            {selectedFiles.size} selected
          </span>
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          <AnimateIcon animateOnHover asChild>
            <Button variant="ghost" size="sm" onClick={batchDownload} aria-label="Download selected">
              <ActionIcon.download size={16} />
              <span className="hidden sm:inline">Download</span>
            </Button>
          </AnimateIcon>
          <AnimateIcon animateOnHover asChild>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setMoveTarget({ names: [...selectedFiles], mode: "move" })}
              aria-label="Move selected"
            >
              <ActionIcon.move size={16} />
              <span className="hidden sm:inline">Move</span>
            </Button>
          </AnimateIcon>
          <AnimateIcon animateOnHover asChild>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDeleteTarget([...selectedFiles])}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              aria-label="Delete selected"
            >
              <ActionIcon.delete size={16} />
              <span className="hidden sm:inline">Delete</span>
            </Button>
          </AnimateIcon>
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          <Button variant="ghost" size="icon-sm" onClick={clearSelection} aria-label="Clear selection" title="Clear selection (Esc)">
            <ActionIcon.close size={16} />
          </Button>
        </div>
      )}

      {/* ---------------- dialogs & panels ---------------- */}

      <FileUploadDialog
        open={uploadOpen}
        onOpenChange={(open) => {
          setUploadOpen(open);
          if (!open) setDroppedFiles(undefined);
        }}
        currentPath={currentPath}
        droppedFiles={droppedFiles}
      />

      <CreateFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        currentPath={currentPath}
        existingNames={existingNames}
      />

      <CodeEditorDialog
        open={newFileOpen}
        onOpenChange={setNewFileOpen}
        currentPath={currentPath}
        onSaveSuccess={refresh}
      />

      <AdvancedSearch
        open={searchOpen}
        onOpenChange={setSearchOpen}
        currentPath={currentPath}
        onNavigate={handleNavigate}
        onPreview={openPreview}
        initialQuery={searchTerm}
      />

      <RenameDialog
        open={!!renameTarget}
        onOpenChange={(open) => !open && setRenameTarget(null)}
        fileName={renameTarget?.name ?? ""}
        isDir={renameTarget?.isDir}
        currentPath={currentPath}
        onSuccess={() => {
          if (renameTarget) {
            setSelectedFiles((prev) => {
              const next = new Set(prev);
              next.delete(renameTarget.name);
              return next;
            });
          }
        }}
        existingNames={existingNames}
      />

      <MoveDialog
        open={!!moveTarget}
        onOpenChange={(open) => !open && setMoveTarget(null)}
        fileNames={moveTarget?.names ?? []}
        mode={moveTarget?.mode ?? "move"}
        currentPath={currentPath}
        onSuccess={() => {
          if (moveTarget?.mode === "move") clearSelection();
        }}
      />

      <ShareLinkDialog
        open={!!shareTarget}
        onOpenChange={(open) => !open && setShareTarget(null)}
        fileName={shareTarget?.name ?? ""}
        currentPath={currentPath}
        isDir={shareTarget?.isDir ?? false}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteSubject}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.length > 1 ? "They" : "It"} will be moved to the trash. Folders are moved
              with everything inside them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteTarget && deleteTarget.length > 1 && (
            <ul className="scrollbar-thin max-h-32 overflow-y-auto rounded-md border border-border bg-sunken px-3 py-2 text-sm text-muted-foreground">
              {deleteTarget.map((n) => (
                <li key={n} className="truncate">
                  {n}
                </li>
              ))}
            </ul>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                const names = deleteTarget ?? [];
                setDeleteTarget(null);
                void deleteEntries(names);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {preview && (
        <FilePreview
          fileName={preview.name}
          isOpen={previewOpen}
          onClose={() => setPreviewOpen(false)}
          currentPath={preview.dir}
        />
      )}

      <Footer />
    </DropZone>
  );
};

export default Index;
