import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import {
  FileQuestion,
  Maximize2,
  Minimize2,
  TriangleAlert,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionIcon } from "@/components/icons/actions";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { isAbort } from "@/lib/api/errors";
import { copyText } from "@/lib/clipboard";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { cn, getFileIcon } from "@/lib/utils";

import { EnhancedVideoPlayer } from "./EnhancedVideoPlayer";
import { EnhancedAudioPlayer } from "./EnhancedAudioPlayer";
import { CodeEditorDialog } from "./CodeEditorDialog";
import { ShareLinkDialog } from "./ShareLinkDialog";
import { getLanguageFromExtension, highlightToHtml } from "./CodeEditor";

interface FilePreviewProps {
  fileName: string;
  isOpen: boolean;
  onClose: () => void;
  currentPath?: string;
}

/*
 * Security notes for previews:
 * - Raster images render through <img>. SVG is fetched and re-typed as
 *   image/svg+xml and still only shown through <img>, where scripts never run.
 * - HTML/HTM/XHTML (and every other text type) is shown as escaped source:
 *   React text, or Prism output via highlightToHtml, which escapes everything
 *   when no grammar applies. Nothing is injected into an iframe.
 * - PDFs are fetched and re-typed as application/pdf, then shown in
 *   <object type="application/pdf"> with a download fallback.
 * - Prism.highlightAll() is never called (it would re-scan the whole page).
 */
const IMAGE_EXT = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif", "ico"];
const VIDEO_EXT = ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v"];
const AUDIO_EXT = ["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus"];
const TEXT_EXT = [
  "txt", "md", "json", "xml", "csv", "log", "env", "ini", "cfg", "conf",
  "toml",
];
const CODE_EXT = [
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "java", "go", "php", "rb",
  "html", "htm", "xhtml", "css", "scss", "sass", "yml", "yaml", "sh", "bash",
  "c", "cpp", "cc", "cxx", "h", "hpp", "rs", "vue", "swift", "kt", "kts",
  "sql", "graphql", "gql", "r", "lua", "perl", "pl", "tf", "hcl", "zig",
  "nim", "ex", "exs", "erl", "clj", "scala", "groovy", "dart",
];
const CONFIG_EXT = [
  "gitignore", "dockerignore", "editorconfig", "prettierrc", "eslintrc",
  "babelrc", "npmrc", "yarnrc",
];
const CONFIG_NAMES = [
  "Dockerfile", "Makefile", "Caddyfile", "Vagrantfile", "Procfile", "Gemfile",
  "Rakefile", ".gitignore", ".dockerignore", ".editorconfig", ".prettierrc",
  ".eslintrc", ".babelrc", ".npmrc", ".yarnrc", "docker-compose.yml",
  "docker-compose.yaml",
];

type PreviewKind =
  | "image"
  | "svg"
  | "pdf"
  | "video"
  | "audio"
  | "code"
  | "text"
  | "config"
  | "none";

function kindFor(fileName: string, ext: string): PreviewKind {
  if (IMAGE_EXT.includes(ext)) return "image";
  if (ext === "svg") return "svg";
  if (ext === "pdf") return "pdf";
  if (VIDEO_EXT.includes(ext)) return "video";
  if (AUDIO_EXT.includes(ext)) return "audio";
  if (CODE_EXT.includes(ext)) return "code";
  if (TEXT_EXT.includes(ext)) return "text";
  if (CONFIG_EXT.includes(ext) || CONFIG_NAMES.includes(fileName)) return "config";
  return "none";
}

const KIND_LABEL: Record<PreviewKind, string> = {
  image: "Image",
  svg: "Image",
  pdf: "PDF",
  video: "Video",
  audio: "Audio",
  code: "Code",
  text: "Text",
  config: "Config",
  none: "File",
};

const isTextKind = (k: PreviewKind) =>
  k === "code" || k === "text" || k === "config";

function joinPath(currentPath: string, fileName: string) {
  return currentPath === "." ? fileName : `${currentPath}/${fileName}`;
}

/**
 * Text content of a previewed file. Lives under `files.all` so saving or
 * changing files (which invalidates that prefix) refreshes open previews.
 */
const fileContentKey = (filePath: string) =>
  [...queryKeys.files.all, "content", filePath] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/**
 * Size and modified time without a new endpoint: ask /files for one byte and
 * read Content-Range / Last-Modified (http.ServeFile supports ranges).
 */
function useFileStat(url: string, enabled: boolean, refreshKey: number) {
  const [stat, setStat] = useState<{ size?: number; modified?: Date } | null>(
    null,
  );

  useEffect(() => {
    if (!enabled) return;
    setStat(null);
    const ctrl = new AbortController();
    fetch(url, { headers: { Range: "bytes=0-0" }, signal: ctrl.signal })
      .then((res) => {
        if (!res.ok) {
          // The preview itself reports why the file can't be read; the
          // details list just shows "Unknown".
          res.body?.cancel().catch(() => {});
          setStat({});
          return;
        }
        const range = res.headers.get("Content-Range");
        const total = range?.split("/")[1];
        let size: number | undefined;
        if (total && total !== "*") size = Number(total);
        else if (res.status === 200) {
          const len = res.headers.get("Content-Length");
          if (len) size = Number(len);
        }
        const lm = res.headers.get("Last-Modified");
        // Only the headers are needed; a failed cancel just lets the 1 byte arrive.
        res.body?.cancel().catch(() => {});
        setStat({
          size: Number.isFinite(size) ? size : undefined,
          modified: lm ? new Date(lm) : undefined,
        });
      })
      .catch(() => {
        // Size and date are secondary: show "Unknown" rather than an error,
        // the preview above surfaces any real connection problem.
        if (!ctrl.signal.aborted) setStat({});
      });
    return () => ctrl.abort();
  }, [url, enabled, refreshKey]);

  return stat;
}

/**
 * Fetches a file and exposes it as a blob: URL with a fixed MIME type. The
 * server serves preview bytes without a trustworthy Content-Type, so PDF and
 * SVG are re-typed client-side (and only ever shown via <object>/<img>).
 */
function useTypedBlobUrl(
  url: string,
  mime: string,
  enabled: boolean,
  onReady: () => void,
  onFail: (msg: string) => void,
) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const cbs = useRef({ onReady, onFail });
  cbs.current = { onReady, onFail };

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    let objectUrl: string | null = null;
    // No timeout: large PDFs can take a while; unmounting aborts the request.
    api<Blob>(url, { signal: ctrl.signal, responseType: "blob", timeout: 0 })
      .then((blob) => {
        objectUrl = URL.createObjectURL(new Blob([blob], { type: mime }));
        setBlobUrl(objectUrl);
        cbs.current.onReady();
      })
      .catch((err: unknown) => {
        // Aborted: the preview closed or switched files; nothing to report.
        if (ctrl.signal.aborted || isAbort(err)) return;
        cbs.current.onFail(describeError(err));
      });
    return () => {
      ctrl.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setBlobUrl(null);
    };
  }, [url, mime, enabled]);

  return blobUrl;
}

/** Icon-only header action with tooltip; the icon animates on hover. */
function HeaderAction({
  label,
  onClick,
  children,
  className,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip>
      <AnimateIcon animateOnHover asChild>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClick}
            aria-label={label}
            className={className}
          >
            {children}
          </Button>
        </TooltipTrigger>
      </AnimateIcon>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function FilePreview({
  fileName,
  isOpen,
  onClose,
  currentPath = ".",
}: FilePreviewProps) {
  const fileExt = fileName.includes(".")
    ? fileName.split(".").pop()?.toLowerCase() || ""
    : fileName.toLowerCase();
  const kind = kindFor(fileName, fileExt);
  const isTextLike = isTextKind(kind);
  const filePath = joinPath(currentPath, fileName);
  const previewUrl = `/files?path=${encodeURIComponent(filePath)}`;
  const downloadUrl = `/download?file=${encodeURIComponent(filePath)}`;

  // Single loader owned by the panel; preview content stays mounted (hidden)
  // while it loads so its own load events can clear it (see upstream c79576e).
  const [loading, setLoading] = useState(kind !== "none");
  const [error, setError] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>("");
  const [contentLoaded, setContentLoaded] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setLoading(kind !== "none");
      setError(null);
      setFileContent("");
      setContentLoaded(false);
    }
  }, [isOpen, fileName, currentPath, kind]);

  const stat = useFileStat(previewUrl, isOpen, refreshKey);

  const markLoaded = () => setLoading(false);
  const fail = (msg: string) => {
    setError(msg);
    setLoading(false);
  };

  const handleDownload = () => {
    try {
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = fileName;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch {
      notify.error(`Couldn't download ${fileName}`, undefined, {
        description: "Try again, or use the download action in the file list.",
      });
    }
  };

  const handleOpenInNewTab = () => {
    window.open(previewUrl, "_blank", "noopener,noreferrer");
  };

  const copy = async (text: string, what: string) => {
    try {
      await copyText(text);
      notify.info(`${what} copied`, { description: text });
    } catch {
      notify.error(`Couldn't copy the ${what.toLowerCase()}`, undefined, {
        description: "Your browser blocked clipboard access. Select and copy it from Details instead.",
      });
    }
  };

  const retryPreview = () => {
    setRefreshKey((prev) => prev + 1);
    setLoading(kind !== "none");
    setError(null);
    setFileContent("");
    setContentLoaded(false);
  };

  const errorTitle =
    kind === "audio"
      ? "Couldn't play this audio file"
      : kind === "video"
        ? "Couldn't play this video"
        : "Couldn't preview this file";

  const canExpand = kind !== "none" && kind !== "audio";
  const ExpandIcon = expanded ? Minimize2 : Maximize2;

  const renderPreview = () => {
    switch (kind) {
      case "image":
        return (
          <ImageView
            src={previewUrl}
            alt={fileName}
            expanded={expanded}
            onLoad={markLoaded}
            onError={() =>
              fail(
                "The image couldn't be loaded. It may be corrupt or in a format your browser can't display.",
              )
            }
          />
        );
      case "svg":
        return (
          <SvgView
            src={previewUrl}
            alt={fileName}
            expanded={expanded}
            onLoad={markLoaded}
            onError={fail}
          />
        );
      case "pdf":
        return (
          <PdfView
            src={previewUrl}
            fileName={fileName}
            expanded={expanded}
            onLoad={markLoaded}
            onError={fail}
            onDownload={handleDownload}
          />
        );
      case "video":
        return (
          <EnhancedVideoPlayer
            src={previewUrl}
            fileName={fileName}
            tall={expanded}
            onLoadedData={markLoaded}
            onError={fail}
          />
        );
      case "audio":
        return (
          <EnhancedAudioPlayer
            src={previewUrl}
            fileName={fileName}
            onLoadedData={markLoaded}
            onError={fail}
          />
        );
      case "code":
      case "text":
      case "config":
        return (
          <TextFilePreview
            fileName={fileName}
            currentPath={currentPath}
            expanded={expanded}
            onLoad={markLoaded}
            onError={fail}
            onContentLoaded={(text) => {
              setFileContent(text);
              setContentLoaded(true);
            }}
          />
        );
      default:
        return (
          <div className="dot-grid grid place-items-center rounded-lg border border-dashed border-border-strong px-6 py-12 text-center">
            <div className="max-w-xs space-y-3 rounded-lg bg-background/85 px-5 py-4">
              <div className="mx-auto grid size-10 place-items-center rounded-md bg-sunken text-muted-foreground">
                <FileQuestion className="size-5" strokeWidth={1.75} />
              </div>
              <p className="text-sm text-muted-foreground">
                No preview for{" "}
                <span className="font-mono text-foreground">
                  {fileExt ? `.${fileExt}` : "this file"}
                </span>{" "}
                files. Download it to open it locally.
              </p>
              <AnimateIcon animateOnHover asChild>
                <Button variant="outline" size="sm" onClick={handleDownload}>
                  <ActionIcon.download size={16} />
                  Download
                </Button>
              </AnimateIcon>
            </div>
          </div>
        );
    }
  };

  return (
    <>
      <Sheet
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetContent
          side="right"
          className={cn(
            "flex w-full flex-col gap-0 p-0 transition-[max-width] duration-300 ease-smooth [&>button:last-child]:hidden",
            expanded ? "sm:max-w-[96vw] xl:max-w-7xl" : "sm:max-w-lg lg:max-w-xl",
          )}
        >
          {/* Header: tile · name · key actions · more · close */}
          <div className="flex items-center gap-3 border-b px-4 py-3">
            <div className="grid size-8 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
              {getFileIcon(fileName, "size-4")}
            </div>
            <div className="min-w-0 flex-1">
              <SheetTitle
                className="truncate text-base font-semibold"
                title={filePath}
              >
                {fileName}
              </SheetTitle>
              <SheetDescription className="eyebrow truncate">
                {KIND_LABEL[kind]}
                {stat?.size !== undefined ? ` · ${formatBytes(stat.size)}` : ""}
              </SheetDescription>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <HeaderAction label="Download" onClick={handleDownload}>
                <ActionIcon.download size={16} />
              </HeaderAction>
              <HeaderAction label="Share" onClick={() => setShareOpen(true)}>
                <ActionIcon.share size={16} />
              </HeaderAction>
              {canExpand && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setExpanded((v) => !v)}
                      aria-label={expanded ? "Collapse panel" : "Expand panel"}
                      aria-pressed={expanded}
                      className="hidden sm:inline-flex"
                    >
                      <ExpandIcon strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {expanded ? "Collapse" : "Expand"}
                  </TooltipContent>
                </Tooltip>
              )}

              <DropdownMenu>
                <Tooltip>
                  <AnimateIcon animateOnHover asChild>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="More actions"
                        >
                          <ActionIcon.more size={16} />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                  </AnimateIcon>
                  <TooltipContent side="bottom">More actions</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="end" className="w-48">
                  {isTextLike && (
                    <DropdownMenuItem
                      disabled={!contentLoaded || !!error}
                      onSelect={() => setEditOpen(true)}
                    >
                      <ActionIcon.edit size={16} />
                      Edit
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={handleOpenInNewTab}>
                    <ActionIcon.openExternal size={16} />
                    Open in new tab
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() =>
                      copy(new URL(downloadUrl, window.location.origin).href, "Link")
                    }
                  >
                    <ActionIcon.copyLink size={16} />
                    Copy link
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => copy(`/${filePath}`, "Path")}>
                    <ActionIcon.copy size={16} />
                    Copy path
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <HeaderAction label="Close" onClick={onClose}>
                <ActionIcon.close size={16} />
              </HeaderAction>
            </div>
          </div>

          {/* Body: preview, then details */}
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
            <div className="p-4" key={`${filePath}#${refreshKey}`}>
              {loading && !error && <PreviewSkeleton kind={kind} />}

              {error && (
                <div
                  className="grid place-items-center rounded-lg border bg-sunken px-6 py-12 text-center animate-fade-in"
                  role="alert"
                >
                  <div className="max-w-sm space-y-3">
                    <div className="mx-auto grid size-10 place-items-center rounded-md bg-destructive/10 text-destructive">
                      <TriangleAlert className="size-5" strokeWidth={1.75} />
                    </div>
                    <h3 className="font-sans text-base font-semibold">
                      {errorTitle}
                    </h3>
                    <p className="text-sm text-muted-foreground">{error}</p>
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button variant="outline" size="sm" onClick={retryPreview}>
                        Try again
                      </Button>
                      <AnimateIcon animateOnHover asChild>
                        <Button variant="outline" size="sm" onClick={handleDownload}>
                          <ActionIcon.download size={16} />
                          Download instead
                        </Button>
                      </AnimateIcon>
                    </div>
                  </div>
                </div>
              )}

              {!error && (
                <div className={loading ? "hidden" : "animate-fade-in"}>
                  {renderPreview()}
                </div>
              )}
            </div>

            <section className="border-t px-4 py-4" aria-labelledby="file-details-heading">
              <h3 id="file-details-heading" className="text-sm font-semibold text-foreground mb-2.5">
                Details
              </h3>
              <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
                <dt className="text-muted-foreground">Size</dt>
                <dd className="font-mono tabular-nums">
                  {stat === null ? (
                    <Skeleton className="h-4 w-16" />
                  ) : stat.size !== undefined ? (
                    <>
                      {formatBytes(stat.size)}
                      {stat.size >= 1024 && (
                        <span className="text-muted-foreground">
                          {" "}
                          ({stat.size.toLocaleString()} bytes)
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-muted-foreground">Unknown</span>
                  )}
                </dd>
                <dt className="text-muted-foreground">Modified</dt>
                <dd className="font-mono tabular-nums">
                  {stat === null ? (
                    <Skeleton className="h-4 w-32" />
                  ) : stat.modified && !Number.isNaN(stat.modified.getTime()) ? (
                    <time dateTime={stat.modified.toISOString()}>
                      {stat.modified.toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </time>
                  ) : (
                    <span className="text-muted-foreground">Unknown</span>
                  )}
                </dd>
                <dt className="text-muted-foreground">Type</dt>
                <dd className="font-mono">
                  {KIND_LABEL[kind]}
                  {fileExt && fileExt !== fileName.toLowerCase() && (
                    <span className="text-muted-foreground"> · .{fileExt}</span>
                  )}
                </dd>
                <dt className="text-muted-foreground">Path</dt>
                <dd className="break-all font-mono">/{filePath}</dd>
              </dl>
            </section>
          </div>
        </SheetContent>
      </Sheet>

      {isTextLike && (
        <CodeEditorDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          currentPath={currentPath}
          initialFileName={fileName}
          initialContent={fileContent}
          mode="edit"
          onSaveSuccess={retryPreview}
        />
      )}

      <ShareLinkDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        fileName={fileName}
        currentPath={currentPath}
        isDir={false}
      />
    </>
  );
}

function PreviewSkeleton({ kind }: { kind: PreviewKind }) {
  if (isTextKind(kind)) {
    return (
      <div className="space-y-2 rounded-lg border bg-sunken p-4" role="status">
        <span className="sr-only">Loading preview</span>
        {[...Array(8)].map((_, i) => (
          <Skeleton
            key={i}
            className="h-3"
            style={{ width: `${85 - (i % 5) * 12}%` }}
          />
        ))}
      </div>
    );
  }
  return (
    <div role="status">
      <span className="sr-only">Loading preview</span>
      <Skeleton className={kind === "audio" ? "h-40 w-full" : "h-[40vh] w-full"} />
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Image                                                                    */
/* ------------------------------------------------------------------------ */

const ZOOM_STEPS = [25, 50, 75, 100, 150, 200, 300, 400];

function ImageView({
  src,
  alt,
  expanded,
  onLoad,
  onError,
}: {
  src: string;
  alt: string;
  expanded: boolean;
  onLoad: () => void;
  onError: () => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  // null = fit to the panel; otherwise percent of natural size.
  const [zoom, setZoom] = useState<number | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);

  const currentScale = () => {
    const img = imgRef.current;
    if (zoom !== null) return zoom;
    if (!img || !natural?.w) return 100;
    return (img.clientWidth / natural.w) * 100;
  };

  const zoomIn = () => {
    const s = currentScale();
    setZoom(ZOOM_STEPS.find((z) => z > s + 0.5) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  };
  const zoomOut = () => {
    const s = currentScale();
    const lower = [...ZOOM_STEPS].reverse().find((z) => z < s - 0.5);
    setZoom(lower ?? ZOOM_STEPS[0]);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "+" || e.key === "=") zoomIn();
    else if (e.key === "-" || e.key === "_") zoomOut();
    else if (e.key === "0") setZoom(null);
    else return;
    e.preventDefault();
  };

  return (
    <div className="relative">
      <div
        tabIndex={0}
        onKeyDown={onKeyDown}
        aria-label={`Image preview of ${alt}. Plus and minus to zoom, 0 to fit.`}
        className={cn(
          "scrollbar-thin flex overflow-auto rounded-lg border bg-sunken p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          zoom === null && "dot-grid",
          expanded ? "h-[calc(100dvh-15rem)] min-h-[320px]" : "h-[50vh] min-h-[240px]",
        )}
        onDoubleClick={() => setZoom(zoom === null ? 100 : null)}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          draggable={false}
          onLoad={(e) => {
            setNatural({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            });
            onLoad();
          }}
          onError={onError}
          style={
            zoom !== null && natural
              ? { width: (natural.w * zoom) / 100, maxWidth: "none", maxHeight: "none" }
              : undefined
          }
          className={cn(
            "m-auto block rounded-sm shadow-medium",
            zoom === null && "max-h-full max-w-full object-contain",
          )}
        />
      </div>

      {/* Zoom control, floating over the well */}
      <div className="absolute bottom-3 right-3 flex items-center rounded-md border bg-card shadow-medium">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={zoomOut}
          disabled={zoom !== null && zoom <= ZOOM_STEPS[0]}
          aria-label="Zoom out"
          title="Zoom out (−)"
          className="rounded-r-none"
        >
          <ZoomOut strokeWidth={1.75} />
        </Button>
        <button
          type="button"
          onClick={() => setZoom(null)}
          className="h-8 min-w-[3.25rem] border-x px-1.5 font-mono text-xs tabular-nums text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Fit to panel"
          title="Fit to panel (0)"
        >
          {zoom === null ? "Fit" : `${zoom}%`}
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={zoomIn}
          disabled={zoom !== null && zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
          aria-label="Zoom in"
          title="Zoom in (+)"
          className="rounded-l-none"
        >
          <ZoomIn strokeWidth={1.75} />
        </Button>
      </div>

      {natural && (
        <p className="mt-2 font-mono text-2xs tabular-nums text-muted-foreground">
          {natural.w} × {natural.h} px
        </p>
      )}
    </div>
  );
}

function SvgView({
  src,
  alt,
  expanded,
  onLoad,
  onError,
}: {
  src: string;
  alt: string;
  expanded: boolean;
  onLoad: () => void;
  onError: (msg: string) => void;
}) {
  // Re-typed as image/svg+xml and only rendered via <img> (no script execution).
  const blobUrl = useTypedBlobUrl(src, "image/svg+xml", true, () => {}, onError);
  if (!blobUrl) return null;
  return (
    <ImageView
      src={blobUrl}
      alt={alt}
      expanded={expanded}
      onLoad={onLoad}
      onError={() => onError("The SVG couldn't be rendered.")}
    />
  );
}

/* ------------------------------------------------------------------------ */
/* PDF                                                                      */
/* ------------------------------------------------------------------------ */

function PdfView({
  src,
  fileName,
  expanded,
  onLoad,
  onError,
  onDownload,
}: {
  src: string;
  fileName: string;
  expanded: boolean;
  onLoad: () => void;
  onError: (msg: string) => void;
  onDownload: () => void;
}) {
  const blobUrl = useTypedBlobUrl(src, "application/pdf", true, onLoad, onError);
  if (!blobUrl) return null;
  return (
    <object
      data={blobUrl}
      type="application/pdf"
      aria-label={`PDF preview of ${fileName}`}
      className={cn(
        "w-full rounded-lg border bg-sunken",
        expanded ? "h-[calc(100dvh-12rem)]" : "h-[65vh]",
      )}
    >
      {/* Fallback when the browser has no inline PDF viewer */}
      <div className="grid h-full place-items-center p-8 text-center">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            This browser can't show PDFs inline.
          </p>
          <AnimateIcon animateOnHover asChild>
            <Button variant="outline" size="sm" onClick={onDownload}>
              <ActionIcon.download size={16} />
              Download PDF
            </Button>
          </AnimateIcon>
        </div>
      </div>
    </object>
  );
}

/* ------------------------------------------------------------------------ */
/* Text / code                                                              */
/* ------------------------------------------------------------------------ */

/** Above this size, skip syntax highlighting to keep the panel responsive. */
const MAX_HIGHLIGHT_CHARS = 200_000;

function TextFilePreview({
  fileName,
  currentPath = ".",
  expanded,
  onLoad,
  onError,
  onContentLoaded,
}: {
  fileName: string;
  currentPath?: string;
  expanded: boolean;
  onLoad: () => void;
  onError: (error: string) => void;
  onContentLoaded?: (content: string) => void;
}) {
  const [wrap, setWrap] = useState(true);
  const filePath = joinPath(currentPath, fileName);

  const { data, error } = useQuery({
    queryKey: fileContentKey(filePath),
    queryFn: ({ signal }) =>
      // No timeout: large text files can take a while; closing aborts it.
      api<string>(`/files?path=${encodeURIComponent(filePath)}`, {
        signal,
        responseType: "text",
        timeout: 0,
      }),
    // Don't keep big file contents cached after the preview closes.
    gcTime: 30_000,
    // Swapping the text under the reader's cursor on tab focus is jarring.
    refetchOnWindowFocus: false,
  });
  const content = data ?? "";

  // Callbacks are recreated on every parent render; keep them in a ref so the
  // effects only re-run when the result changes.
  const cbs = useRef({ onLoad, onError, onContentLoaded });
  cbs.current = { onLoad, onError, onContentLoaded };

  useEffect(() => {
    if (data === undefined) return;
    cbs.current.onContentLoaded?.(data);
    cbs.current.onLoad();
  }, [data]);

  useEffect(() => {
    // Only a first-load failure replaces the preview; with content on screen
    // a failed background refresh keeps showing what was loaded.
    if (error && data === undefined) cbs.current.onError(describeError(error));
  }, [error, data]);

  const fileExt = fileName.includes(".")
    ? fileName.split(".").pop()?.toLowerCase() || ""
    : fileName.toLowerCase();
  const language = getLanguageFromExtension(fileExt);
  const canHighlight =
    language !== "text" && content.length <= MAX_HIGHLIGHT_CHARS;

  // Safe HTML: Prism output (escapes token text) or fully escaped text.
  const highlighted = useMemo(
    () => (canHighlight ? highlightToHtml(content, language) : null),
    [canHighlight, content, language],
  );

  const lines = content ? content.split("\n").length : 0;
  const preClass = cn(
    "editor-pre font-mono text-xs leading-[1.65] text-foreground",
    wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
  );

  return (
    <div className="overflow-hidden rounded-lg border bg-sunken">
      <div className="flex h-8 items-center justify-between gap-3 border-b bg-card px-3 font-mono text-2xs tabular-nums text-muted-foreground">
        <span>{language === "text" ? "plain text" : language}</span>
        <div className="flex items-center gap-3">
          <span>
            {lines.toLocaleString()} line{lines === 1 ? "" : "s"}
          </span>
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            aria-pressed={wrap}
            className="rounded-sm px-1 transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {wrap ? "Wrap on" : "Wrap off"}
          </button>
        </div>
      </div>
      <div
        className={cn(
          "scrollbar-thin overflow-auto p-4",
          expanded ? "max-h-[calc(100dvh-15rem)]" : "max-h-[60vh]",
        )}
      >
        {highlighted !== null ? (
          <pre className={preClass}>
            <code dangerouslySetInnerHTML={{ __html: highlighted }} />
          </pre>
        ) : (
          <pre className={preClass}>
            <code>{content}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
