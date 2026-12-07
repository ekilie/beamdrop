import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ActionIcon } from "@/components/icons/actions";
import { LabeledProgressIndicator } from "@/components/watermelon/labeled-progress-indicator";
import { cn, formatBytes, getFileIcon, getFileTone } from "@/lib/utils";
import { displayPath } from "@/lib/filePath";
import { SESSION_EXPIRED_EVENT } from "@/lib/api/client";
import { ApiError, errorFromResponse } from "@/lib/api/errors";
import { describeError } from "@/lib/notify";
import { getCSRFToken } from "@/lib/csrf";

/* ------------------------------------------------------------------ */
/* Upload transport                                                    */
/* ------------------------------------------------------------------ */

export interface UploadResult {
  ok: boolean;
  status: number;
  /** Human-readable outcome: "Uploaded", or why it failed and what to do. */
  message: string;
  /** Set when `ok` is false; same shape as failures from `api()`. */
  error?: ApiError;
}


/** An ApiError for a finished XHR, read the same way `errorFromResponse` reads a fetch Response. */
async function errorFromXHR(xhr: XMLHttpRequest): Promise<ApiError> {
  const headers = new Headers();
  for (const name of ["Content-Type", "Retry-After", "X-Request-ID"]) {
    const value = xhr.getResponseHeader(name);
    if (value) headers.set(name, value);
  }
  // A Response can't carry status 0/1xx, or a body with 204/205/304.
  const status = xhr.status >= 200 && xhr.status <= 599 ? xhr.status : 500;
  const body = [204, 205, 304].includes(status) ? null : xhr.responseText || null;
  return errorFromResponse(new Response(body, { status, headers }));
}

/** Row text for a failed upload: describeError, plus the size-limit hint a dropped connection deserves. */
function uploadFailureMessage(error: ApiError): string {
  if (error.kind === "unreachable") {
    return "The connection dropped. The server may have stopped, or the file may exceed a proxy's size limit.";
  }
  return describeError(error);
}

/**
 * Uploads one file to POST /upload (multipart field `file`) into `currentPath`
 * (sent as the `path` form field), reporting progress 0–100. Never rejects:
 * failures resolve with `ok: false`, an `ApiError` and a human message
 * (413 → size limit, 429 → rate limited, honouring Retry-After).
 */
export function uploadFileXHR(
  file: File,
  currentPath: string,
  onProgress?: (pct: number) => void,
  fileName?: string,
): { promise: Promise<UploadResult>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<UploadResult>((resolve) => {
    const formData = new FormData();
    if (fileName) formData.append("file", file, fileName);
    else formData.append("file", file);
    if (currentPath && currentPath !== ".") {
      formData.append("path", currentPath);
    }

    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable) onProgress?.((e.loaded / e.total) * 100);
    });

    const fail = (error: ApiError) =>
      resolve({ ok: false, status: error.status ?? 0, message: uploadFailureMessage(error), error });

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ ok: true, status: xhr.status, message: "Uploaded" });
        return;
      }
      void errorFromXHR(xhr).then((error) => {
        // Same contract as api(): a 401 hands off to the auth context.
        if (error.kind === "session") window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
        fail(error);
      });
    };
    xhr.onerror = () =>
      fail(new ApiError({ kind: navigator.onLine === false ? "offline" : "unreachable" }));
    xhr.onabort = () => fail(new ApiError({ kind: "aborted" }));

    xhr.open("POST", "/upload");
    // The fetch CSRF interceptor doesn't see XHR, so attach the token by hand.
    const token = getCSRFToken();
    if (token) xhr.setRequestHeader("X-CSRF-Token", token);
    xhr.send(formData);
  });
  return { promise, abort: () => xhr.abort() };
}

/* ------------------------------------------------------------------ */
/* Drop area                                                           */
/* ------------------------------------------------------------------ */

interface UploadDropAreaProps {
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  disabled?: boolean;
  title?: string;
  hint?: React.ReactNode;
  className?: string;
}

/** Dashed, sunken, dotted drop target with a click-to-browse input. */
export function UploadDropArea({ onFiles, multiple = true, disabled, title, hint, className }: UploadDropAreaProps) {
  const [isDragging, setIsDragging] = useState(false);
  const depth = useRef(0);

  const take = (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };

  return (
    <label
      onDragEnter={(e) => {
        e.preventDefault();
        e.stopPropagation();
        depth.current += 1;
        setIsDragging(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        depth.current = 0;
        setIsDragging(false);
        if (!disabled) take(e.dataTransfer.files);
      }}
      className={cn(
        "dot-grid group relative flex cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border-strong bg-sunken px-6 py-8 text-center transition-colors duration-150 ease-smooth",
        "focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
        "hover:border-primary/60",
        isDragging && "border-primary bg-primary-soft/60",
        disabled && "pointer-events-none opacity-60",
        className,
      )}
    >
      <span
        className={cn(
          "grid size-11 place-items-center rounded-md border border-border bg-card text-muted-foreground shadow-subtle transition-colors duration-150",
          isDragging ? "border-primary/40 text-primary" : "group-hover:text-foreground",
        )}
      >
        <ActionIcon.upload size={22} animate={isDragging} loop={isDragging} />
      </span>
      <span className="space-y-1">
        <span className="block text-sm font-medium text-foreground">
          {isDragging ? "Release to add files" : (title ?? "Drop files here or click to browse")}
        </span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <input
        type="file"
        multiple={multiple}
        disabled={disabled}
        className="sr-only"
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
    </label>
  );
}

/* ------------------------------------------------------------------ */
/* Upload row                                                          */
/* ------------------------------------------------------------------ */

export type UploadStatus = "pending" | "uploading" | "success" | "error";

const STATUS_BADGE: Record<UploadStatus, { label: string; variant: "outline" | "info" | "success" | "destructive" }> = {
  pending: { label: "Queued", variant: "outline" },
  uploading: { label: "Uploading", variant: "info" },
  success: { label: "Done", variant: "success" },
  error: { label: "Failed", variant: "destructive" },
};

interface UploadRowProps {
  file: File;
  status: UploadStatus;
  progress: number;
  error?: string;
  onRemove?: () => void;
  onRetry?: () => void;
}

export function UploadRow({ file, status, progress, error, onRemove, onRetry }: UploadRowProps) {
  const badge = STATUS_BADGE[status];
  const pct = status === "success" ? 100 : Math.round(progress);
  return (
    <li className="rounded-md border border-border bg-card px-3 py-2.5">
      <div className="flex items-center gap-3">
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-md", getFileTone(file.name).tile)}>
          {getFileIcon(file.name, "size-4 text-current")}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-foreground" title={file.name}>
            {file.name}
          </p>
          <p className="font-mono text-2xs text-muted-foreground">{formatBytes(file.size)}</p>
        </div>
        <Badge variant={badge.variant}>{badge.label}</Badge>
        {status === "error" && onRetry && (
          <Button variant="ghost" size="icon-sm" onClick={onRetry} aria-label={`Retry ${file.name}`} title="Retry">
            <RotateCcw strokeWidth={1.75} />
          </Button>
        )}
        {onRemove && status !== "uploading" && (
          <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label={`Remove ${file.name}`} title="Remove">
            <X strokeWidth={1.75} />
          </Button>
        )}
      </div>
      {status === "uploading" && (
        <div className="mt-2">
          <LabeledProgressIndicator
            labels={[`${formatBytes((file.size * pct) / 100)} of ${formatBytes(file.size)}`]}
            progress={`${pct}%`}
          />
        </div>
      )}
      {status === "error" && error && (
        <p className="mt-1.5 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Multi-file upload module                                            */
/* ------------------------------------------------------------------ */

export interface UploadBatchResult {
  /** Files in this run (a retry is a run of one). */
  total: number;
  succeeded: number;
  failures: { name: string; error: ApiError }[];
}

interface FileUploadModuleProps {
  /** Called once each run finishes, whatever the outcome. */
  onBatchComplete: (result: UploadBatchResult) => void;
  currentPath?: string;
  className?: string;
  /** Files to enqueue when this array identity changes (e.g. a page-level drop). */
  initialFiles?: File[];
  /** Start uploading `initialFiles` immediately. */
  autoStart?: boolean;
  /** Reports whether an upload is in flight (lets a dialog block closing). */
  onBusyChange?: (busy: boolean) => void;
}

interface UploadFile {
  file: File;
  id: string;
  progress: number;
  status: UploadStatus;
  error?: string;
}

const CONCURRENCY = 2;
const newId = () => Math.random().toString(36).slice(2, 10);

export const FileUploadModule = ({
  onBatchComplete,
  currentPath = ".",
  className,
  initialFiles,
  autoStart = false,
  onBusyChange,
}: FileUploadModuleProps) => {
  const [uploadFiles, setUploadFiles] = useState<UploadFile[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const queueRef = useRef<UploadFile[]>([]);
  queueRef.current = uploadFiles;
  // Uploads outlive this component (closing the dialog unmounts it), so the
  // completion callback is read through a ref at the end of each run.
  const completeRef = useRef(onBatchComplete);
  completeRef.current = onBatchComplete;

  useEffect(() => onBusyChange?.(isUploading), [isUploading, onBusyChange]);

  const patch = (id: string, p: Partial<UploadFile>) =>
    setUploadFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...p } : f)));

  const addFiles = useCallback((files: File[]): UploadFile[] => {
    const items = files.map((file) => ({ file, id: newId(), progress: 0, status: "pending" as const }));
    setUploadFiles((prev) => [...prev, ...items]);
    return items;
  }, []);

  const runUploads = useCallback(
    async (items: UploadFile[]) => {
      if (items.length === 0) return;
      setIsUploading(true);
      let succeeded = 0;
      let next = 0;
      const failures: UploadBatchResult["failures"] = [];
      const worker = async () => {
        while (next < items.length) {
          const item = items[next++];
          patch(item.id, { status: "uploading", progress: 0, error: undefined });
          const { promise } = uploadFileXHR(item.file, currentPath, (progress) => patch(item.id, { progress }));
          const result = await promise;
          if (result.ok) {
            succeeded++;
            patch(item.id, { status: "success", progress: 100 });
          } else {
            failures.push({ name: item.file.name, error: result.error ?? new ApiError({ kind: "unknown" }) });
            patch(item.id, { status: "error", error: result.message });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
      setIsUploading(false);

      completeRef.current({ total: items.length, succeeded, failures });
      // Drop finished rows once everything in this batch succeeded.
      if (succeeded === items.length) {
        const done = new Set(items.map((i) => i.id));
        setUploadFiles((prev) => prev.filter((f) => !done.has(f.id)));
      }
    },
    [currentPath],
  );

  // Enqueue files handed in from outside (page drop).
  const seenInitial = useRef<File[] | undefined>(undefined);
  useEffect(() => {
    if (!initialFiles || initialFiles.length === 0 || seenInitial.current === initialFiles) return;
    seenInitial.current = initialFiles;
    const items = addFiles(initialFiles);
    if (autoStart) void runUploads(items);
  }, [initialFiles, autoStart, addFiles, runUploads]);

  const pending = uploadFiles.filter((f) => f.status === "pending");
  const hasDone = uploadFiles.some((f) => f.status === "success");

  const retry = (id: string) => {
    const item = queueRef.current.find((f) => f.id === id);
    if (item) void runUploads([{ ...item, status: "pending", progress: 0 }]);
  };

  return (
    <div className={cn("space-y-4", className)}>
      <UploadDropArea
        onFiles={addFiles}
        hint={
          <>
            Uploading to <span className="font-mono text-foreground">{displayPath(currentPath)}</span>
          </>
        }
      />

      {uploadFiles.length > 0 && (
        <section className="space-y-2" aria-label="Upload queue">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-foreground">
              Queue <span className="tabular-nums">· {uploadFiles.length}</span>
            </h4>
            <div className="flex gap-1">
              {hasDone && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setUploadFiles((prev) => prev.filter((f) => f.status !== "success"))}
                >
                  Clear finished
                </Button>
              )}
              {!isUploading && (
                <Button variant="ghost" size="sm" onClick={() => setUploadFiles([])}>
                  Clear all
                </Button>
              )}
            </div>
          </div>

          <ul className="scrollbar-thin max-h-72 space-y-1.5 overflow-auto pr-1">
            {uploadFiles.map((u) => (
              <UploadRow
                key={u.id}
                file={u.file}
                status={u.status}
                progress={u.progress}
                error={u.error}
                onRemove={() => setUploadFiles((prev) => prev.filter((f) => f.id !== u.id))}
                onRetry={isUploading ? undefined : () => retry(u.id)}
              />
            ))}
          </ul>
        </section>
      )}

      {pending.length > 0 && (
        <Button onClick={() => void runUploads(pending)} disabled={isUploading} className="w-full">
          <ActionIcon.upload size={16} />
          {isUploading ? "Uploading…" : `Upload ${pending.length} ${pending.length === 1 ? "file" : "files"}`}
        </Button>
      )}
    </div>
  );
};
