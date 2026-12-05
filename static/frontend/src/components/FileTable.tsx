import React from "react";
import { ArrowDown, ArrowUp, Folder } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ActionIcon } from "@/components/icons/actions";
import {
  FileActionsMenu,
  InlineAction,
  REVEAL_ON_HOVER,
  type FileActions,
  type FileItem,
} from "@/components/FileActionsMenu";
import { cn, formatModTime, getFileIcon, getFileTone, FOLDER_TONE } from "@/lib/utils";
import { joinPath } from "@/lib/filePath";

export type SortField = "name" | "size" | "modTime";
export type SortOrder = "asc" | "desc";

interface FileTableProps {
  /** Already filtered and sorted (folders first) by the page. */
  files: FileItem[];
  isLoading: boolean;
  currentPath?: string;
  starredFiles: Set<string>;
  actions: FileActions;
  sortField: SortField;
  sortOrder: SortOrder;
  onSort: (field: SortField) => void;
  selectedFiles: Set<string>;
  onToggleSelect: (fileName: string, range?: boolean) => void;
  onSelectAll: () => void;
}

const CHECKBOX_CLASS =
  "size-4 cursor-pointer rounded-sm border-border-strong accent-primary align-middle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Selection checkbox: hidden until the row is hovered/focused, unless something is selected. */
function SelectBox({
  checked,
  visible,
  label,
  onToggle,
  indeterminate,
  revealClass = REVEAL_ON_HOVER,
}: {
  checked: boolean;
  visible: boolean;
  label: string;
  /** `shift` is true for shift-click (range select). */
  onToggle: (shift: boolean) => void;
  indeterminate?: boolean;
  revealClass?: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={(el) => {
        if (el) el.indeterminate = !!indeterminate;
      }}
      onChange={() => undefined}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(e.shiftKey);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={label}
      className={cn(CHECKBOX_CLASS, !(visible || checked) && revealClass)}
    />
  );
}

function SortHead({
  field,
  label,
  sortField,
  sortOrder,
  onSort,
  className,
}: {
  field: SortField;
  label: string;
  sortField: SortField;
  sortOrder: SortOrder;
  onSort: (field: SortField) => void;
  className?: string;
}) {
  const active = sortField === field;
  const Arrow = sortOrder === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={className}
      aria-sort={active ? (sortOrder === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={cn(
          "group/sort -mx-1 inline-flex h-7 items-center gap-1 rounded-sm px-1 uppercase tracking-[inherit] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active && "text-foreground",
        )}
      >
        {label}
        <Arrow
          className={cn(
            "size-3 transition-opacity",
            active ? "opacity-100" : "opacity-0 group-hover/sort:opacity-60",
          )}
          strokeWidth={2}
          aria-hidden
        />
      </button>
    </TableHead>
  );
}

const FileTable: React.FC<FileTableProps> = ({
  files,
  isLoading,
  currentPath = ".",
  starredFiles,
  actions,
  sortField,
  sortOrder,
  onSort,
  selectedFiles,
  onToggleSelect,
  onSelectAll,
}) => {
  const selecting = selectedFiles.size > 0;
  const allSelected = files.length > 0 && files.every((f) => selectedFiles.has(f.name));

  const onRowKeyDown = (file: FileItem) => (e: React.KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget) return;
    switch (e.key) {
      case "Enter":
        e.preventDefault();
        actions.open(file);
        break;
      case " ":
        e.preventDefault();
        onToggleSelect(file.name, e.shiftKey);
        break;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        actions.requestDelete(file);
        break;
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        const sibling =
          e.key === "ArrowDown"
            ? e.currentTarget.nextElementSibling
            : e.currentTarget.previousElementSibling;
        (sibling as HTMLElement | null)?.focus();
        break;
      }
    }
  };

  return (
    <div className="group/table overflow-hidden rounded-lg border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow className="bg-sunken/40">
            <TableHead className="w-10 pl-4 pr-0">
              {!isLoading && files.length > 0 && (
                <SelectBox
                  checked={allSelected}
                  indeterminate={selecting && !allSelected}
                  visible={selecting}
                  label={allSelected ? "Clear selection" : "Select all"}
                  onToggle={() => onSelectAll()}
                  revealClass="opacity-0 transition-opacity group-hover/table:opacity-100 focus-visible:opacity-100 touch-visible"
                />
              )}
            </TableHead>
            <SortHead field="name" label="Name" sortField={sortField} sortOrder={sortOrder} onSort={onSort} />
            <SortHead
              field="size"
              label="Size"
              sortField={sortField}
              sortOrder={sortOrder}
              onSort={onSort}
              className="hidden w-28 md:table-cell"
            />
            <SortHead
              field="modTime"
              label="Modified"
              sortField={sortField}
              sortOrder={sortOrder}
              onSort={onSort}
              className="hidden w-44 lg:table-cell"
            />
            <TableHead className="w-32">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading
            ? Array.from({ length: 6 }, (_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell className="pl-4 pr-0" />
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Skeleton className="size-8 rounded-md" />
                      <Skeleton className="h-3.5" style={{ width: `${40 + ((i * 37) % 40)}%` }} />
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <Skeleton className="h-3 w-14" />
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    <Skeleton className="h-3 w-24" />
                  </TableCell>
                  <TableCell />
                </TableRow>
              ))
            : files.map((file) => {
                const filePath = file.path || joinPath(currentPath, file.name);
                const isStarred = file.isStarred ?? starredFiles.has(filePath);
                const isSelected = selectedFiles.has(file.name);
                const tone = file.isDir ? FOLDER_TONE : getFileTone(file.name);
                return (
                  <TableRow
                    key={file.name}
                    tabIndex={0}
                    data-state={isSelected ? "selected" : undefined}
                    aria-selected={isSelected}
                    className="group cursor-pointer focus-visible:bg-accent/60 focus-visible:outline-none"
                    onClick={(e) => {
                      if (selecting && (e.metaKey || e.ctrlKey || e.shiftKey)) {
                        onToggleSelect(file.name, e.shiftKey);
                        return;
                      }
                      actions.open(file);
                    }}
                    onKeyDown={onRowKeyDown(file)}
                  >
                    <TableCell className="pl-4 pr-0" onClick={(e) => e.stopPropagation()}>
                      <SelectBox
                        checked={isSelected}
                        visible={selecting}
                        label={`Select ${file.name}`}
                        onToggle={(shift) => onToggleSelect(file.name, shift)}
                      />
                    </TableCell>
                    <TableCell className="max-w-0">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className={cn("grid size-8 shrink-0 place-items-center rounded-md", tone.tile)}>
                          {file.isDir ? (
                            <Folder className="size-4" strokeWidth={1.75} aria-hidden />
                          ) : (
                            getFileIcon(file.name, "size-4 text-current")
                          )}
                        </span>
                        <span className="truncate text-sm text-foreground" title={file.name}>
                          {file.name}
                        </span>
                        {isStarred && (
                          <ActionIcon.star
                            size={14}
                            className="shrink-0 fill-current text-primary"
                            aria-label="Starred"
                          />
                        )}
                      </div>
                      {/* Size/date collapse under the name on narrow screens */}
                      <p className="mt-0.5 pl-11 font-mono text-2xs text-muted-foreground md:hidden">
                        {file.isDir ? "Folder" : file.size} · {formatModTime(file.modTime)}
                      </p>
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs tabular-nums text-muted-foreground md:table-cell">
                      {file.isDir ? "—" : file.size}
                    </TableCell>
                    <TableCell
                      className="hidden whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground lg:table-cell"
                      title={file.modTime}
                    >
                      {formatModTime(file.modTime)}
                    </TableCell>
                    <TableCell className="py-1 pr-2" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-0.5">
                        <div className={cn("hidden items-center gap-0.5 sm:flex", REVEAL_ON_HOVER)}>
                          <InlineAction
                            label={file.isDir ? `Download ${file.name} as zip` : `Download ${file.name}`}
                            icon={ActionIcon.download}
                            onClick={() => actions.download(file)}
                          />
                          <InlineAction
                            label={`Share ${file.name}`}
                            icon={ActionIcon.share}
                            onClick={() => actions.share(file)}
                          />
                        </div>
                        <FileActionsMenu
                          file={file}
                          isStarred={isStarred}
                          actions={actions}
                          className={cn(REVEAL_ON_HOVER, "data-[state=open]:opacity-100")}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
        </TableBody>
      </Table>
    </div>
  );
};

export default FileTable;
