import React, { useState } from "react";
import { Folder } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionIcon } from "@/components/icons/actions";
import {
  FileActionsMenu,
  InlineAction,
  REVEAL_ON_HOVER,
  type FileActions,
  type FileItem,
} from "@/components/FileActionsMenu";
import { cn, getFileIcon, getFileTone, isImageFile, FOLDER_TONE } from "@/lib/utils";
import { joinPath } from "@/lib/filePath";

interface FileGridViewProps {
  /** Already filtered and sorted (folders first) by the page. */
  files: FileItem[];
  isLoading?: boolean;
  currentPath: string;
  starredFiles: Set<string>;
  actions: FileActions;
  selectedFiles: Set<string>;
  onToggleSelect: (fileName: string, range?: boolean) => void;
}

const GRID_CLASS = "grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6";

function Thumbnail({ file, currentPath }: { file: FileItem; currentPath: string }) {
  const [failed, setFailed] = useState(false);
  const tone = file.isDir ? FOLDER_TONE : getFileTone(file.name);

  if (!file.isDir && isImageFile(file.name) && !failed) {
    return (
      <img
        src={`/preview?file=${encodeURIComponent(file.path || joinPath(currentPath, file.name))}`}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className="size-full object-cover"
      />
    );
  }

  return (
    <div className="grid size-full place-items-center bg-sunken/60">
      <span className={cn("grid size-12 place-items-center rounded-lg", tone.tile)}>
        {file.isDir ? (
          <Folder className="size-6" strokeWidth={1.75} aria-hidden />
        ) : (
          getFileIcon(file.name, "size-6 text-current")
        )}
      </span>
    </div>
  );
}

export const FileGridView: React.FC<FileGridViewProps> = ({
  files,
  isLoading,
  currentPath,
  starredFiles,
  actions,
  selectedFiles,
  onToggleSelect,
}) => {
  const selecting = selectedFiles.size > 0;

  if (isLoading) {
    return (
      <div className={GRID_CLASS}>
        {Array.from({ length: 12 }, (_, i) => (
          <div key={i} className="overflow-hidden rounded-lg border border-border bg-card">
            <Skeleton className="aspect-[4/3] w-full rounded-none" />
            <div className="space-y-1.5 p-2.5">
              <Skeleton className="h-3.5 w-3/4" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const onTileKeyDown = (file: FileItem) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      actions.open(file);
    } else if (e.key === " ") {
      e.preventDefault();
      onToggleSelect(file.name, e.shiftKey);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      actions.requestDelete(file);
    }
  };

  return (
    <ul className={GRID_CLASS} aria-label="Files">
      {files.map((file) => {
        const filePath = file.path || joinPath(currentPath, file.name);
        const isStarred = file.isStarred ?? starredFiles.has(filePath);
        const isSelected = selectedFiles.has(file.name);

        return (
          <li key={file.name}>
            <div
              role="button"
              tabIndex={0}
              aria-label={`${file.isDir ? "Open folder" : "Preview"} ${file.name}`}
              aria-pressed={isSelected}
              onClick={(e) => {
                if (selecting && (e.metaKey || e.ctrlKey || e.shiftKey)) {
                  onToggleSelect(file.name, e.shiftKey);
                  return;
                }
                actions.open(file);
              }}
              onKeyDown={onTileKeyDown(file)}
              className={cn(
                "group relative cursor-pointer overflow-hidden rounded-lg border border-border bg-card text-left transition-[border-color,box-shadow] duration-150 ease-smooth",
                "hover:border-border-strong hover:shadow-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                isSelected && "border-primary ring-1 ring-primary",
              )}
            >
              <div className="relative aspect-[4/3] overflow-hidden border-b border-border">
                <Thumbnail file={file} currentPath={currentPath} />

                {/* Selection, top-left; hidden until hover unless selecting */}
                <label
                  className={cn(
                    "absolute left-2 top-2 grid size-6 place-items-center rounded-sm bg-card/90 shadow-subtle",
                    !(selecting || isSelected) && REVEAL_ON_HOVER,
                  )}
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect(file.name, e.shiftKey);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    aria-label={`Select ${file.name}`}
                    className="size-4 cursor-pointer accent-primary"
                  />
                </label>

                {isStarred && (
                  <span className="absolute right-2 top-2 grid size-6 place-items-center rounded-sm bg-card/90 shadow-subtle">
                    <ActionIcon.star size={14} className="fill-current text-primary" aria-label="Starred" />
                  </span>
                )}

                {/* Quick actions, bottom-right on hover */}
                <div
                  className={cn(
                    "absolute bottom-2 right-2 hidden items-center gap-0.5 rounded-md border border-border bg-card/95 p-0.5 shadow-medium sm:flex",
                    REVEAL_ON_HOVER,
                  )}
                  onClick={(e) => e.stopPropagation()}
                >
                  <InlineAction
                    label={file.isDir ? `Download ${file.name} as zip` : `Download ${file.name}`}
                    icon={ActionIcon.download}
                    onClick={() => actions.download(file)}
                  />
                  <InlineAction label={`Share ${file.name}`} icon={ActionIcon.share} onClick={() => actions.share(file)} />
                </div>
              </div>

              <div className="flex items-center gap-1 py-1.5 pl-2.5 pr-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground" title={file.name}>
                    {file.name}
                  </p>
                  <p className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {file.isDir ? "Folder" : file.size}
                  </p>
                </div>
                <FileActionsMenu
                  file={file}
                  isStarred={isStarred}
                  actions={actions}
                  className={cn(REVEAL_ON_HOVER, "data-[state=open]:opacity-100")}
                />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
};
