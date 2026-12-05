import { useState, useEffect, useCallback, type ReactNode } from "react";
import { useParams, useNavigate } from "@tanstack/react-router";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "@/hooks/use-toast";
import { ActionIcon, StatusIcon } from "@/components/icons/actions";
import { ArrowRight } from "@/components/animate-ui/icons/arrow-right";
import { FileText } from "@/components/animate-ui/icons/file-text";
import { LoaderCircle } from "@/components/animate-ui/icons/loader-circle";
import { Lock } from "@/components/animate-ui/icons/lock";
import { Logo } from "@/components/brand/Logo";
import { MeshPanel } from "@/components/brand/MeshHero";
import { SHARE_GLYPHS } from "@/components/brand/FloatingFileGlyphs";
import {
  PasswordField,
  useCooldown,
  pluralSeconds,
} from "@/components/brand/PasswordField";
import { parseRetryAfter } from "@/context/auth";
import { cn, getFileIcon } from "@/lib/utils";

interface ShareEntry {
  name: string;
  size: string;
  modTime: string;
  isDir: boolean;
  path: string;
}

interface ShareFileInfo {
  path: string;
  name?: string;
  size?: string;
  sizeBytes?: number;
  contentType?: string;
  isFile?: boolean;
  files?: ShareEntry[] | null;
  isDir?: boolean;
  requiresPassword?: boolean;
}

type PreviewType = "image" | "video" | "audio" | "pdf" | "unsupported";

function getPreviewType(contentType: string): PreviewType {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (contentType === "application/pdf") return "pdf";
  return "unsupported";
}

function getInfoUrl(token: string): string {
  return `/api/shares/access/${encodeURIComponent(token)}`;
}

function getInlineUrl(token: string): string {
  return `${getInfoUrl(token)}?mode=inline`;
}

function getDownloadUrl(token: string, filePath?: string): string {
  const base = `${getInfoUrl(token)}?mode=download`;
  return filePath ? `${base}&file=${encodeURIComponent(filePath)}` : base;
}

/** The password travels in a header only (never in the query string). */
function shareHeaders(password?: string): Record<string, string> {
  return password ? { "X-Share-Password": password } : {};
}

/** Thrown for HTTP 429 so the UI can run a cooldown. */
class RateLimitedError extends Error {
  constructor(public seconds: number) {
    super(`Too many attempts. Try again in ${pluralSeconds(seconds)}.`);
  }
}

/** Filename from a Content-Disposition header (filename* or filename). */
function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = header.match(/filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall through to plain filename */
    }
  }
  const plain = header.match(/filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;\s]+))/i);
  if (plain) return (plain[1] ?? plain[2]).replace(/\\(.)/g, "$1");
  return null;
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data.error === "string" && data.error) return data.error;
    if (data && typeof data.message === "string" && data.message) return data.message;
  } catch {
    /* non-JSON body */
  }
  return fallback;
}

const baseName = (p?: string) =>
  p ? (p.split("/").filter(Boolean).pop() ?? p) : "Shared item";

/** Fetch a share URL as a blob and hand it to the browser as a download. */
async function saveFromShare(url: string, password: string | undefined, fallbackName: string) {
  const res = await fetch(url, { headers: shareHeaders(password), cache: "no-store" });
  if (res.status === 429) {
    throw new RateLimitedError(parseRetryAfter(res.headers.get("Retry-After")));
  }
  if (!res.ok) {
    throw new Error(await readError(res, "The file couldn't be downloaded. Try again."));
  }
  const name = filenameFromDisposition(res.headers.get("content-disposition")) || fallbackName;
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
  return name;
}

export default function ShareAccess() {
  const { token } = useParams({ from: "/share/$token" });
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  // The password that actually unlocked the share; used for every later
  // request so editing the field afterwards can't break downloads.
  const [unlockedWith, setUnlockedWith] = useState<string | undefined>();
  const [fileInfo, setFileInfo] = useState<ShareFileInfo | null>(null);
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const remaining = useCooldown(lockedUntil);
  const locked = remaining > 0;

  const fetchShareInfo = useCallback(
    async (pwd?: string) => {
      if (!token) return;

      setIsLoading(true);
      setError(null);
      setLockedUntil(null);

      try {
        // no-store: the share URL must never be answered from the HTTP cache.
        const response = await fetch(getInfoUrl(token), {
          headers: shareHeaders(pwd),
          cache: "no-store",
        });

        if (response.status === 429) {
          throw new RateLimitedError(parseRetryAfter(response.headers.get("Retry-After")));
        }

        if (response.status === 401) {
          const data = await response.json().catch(() => ({}));
          if (data.requiresPassword) {
            setRequiresPassword(true);
            setFileInfo(data);
            return;
          }
          throw new Error("That password didn't match. Try again.");
        }

        if (!response.ok) {
          throw new Error(await readError(response, "This link couldn't be opened."));
        }

        // Always JSON: metadata for files, a listing for folders.
        const data: ShareFileInfo = await response.json();
        setFileInfo(data);
        setRequiresPassword(false);
        setUnlockedWith(pwd);
      } catch (err: unknown) {
        if (err instanceof RateLimitedError) {
          setLockedUntil(Date.now() + err.seconds * 1000);
        }
        setError(err instanceof Error ? err.message : "This link couldn't be opened.");
      } finally {
        setIsLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    fetchShareInfo();
  }, [fetchShareInfo]);

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (locked || isLoading) return;
    if (!password.trim()) {
      setLockedUntil(null);
      setError("Enter the password for this link.");
      return;
    }
    fetchShareInfo(password);
  };

  /** Download the whole share (file, or folder as ZIP) or one entry inside it. */
  const download = async (entry?: ShareEntry) => {
    if (!token || downloading) return;
    const key = entry?.path ?? "__root__";
    const fallback = entry
      ? entry.isDir
        ? `${entry.name}.zip`
        : entry.name
      : fileInfo?.isDir
        ? `${baseName(fileInfo.path)}.zip`
        : fileInfo?.name || baseName(fileInfo?.path);
    setDownloading(key);
    try {
      const name = await saveFromShare(getDownloadUrl(token, entry?.path), unlockedWith, fallback);
      toast({ title: "Download started", description: name });
    } catch (err) {
      toast({
        title: "Download failed",
        description: err instanceof Error ? err.message : "The file couldn't be downloaded. Try again.",
        variant: "destructive",
      });
    } finally {
      setDownloading(null);
    }
  };

  const rateLimited = error !== null && lockedUntil !== null;
  const showError = rateLimited ? locked : error !== null;

  const errorLine = showError && (
    <p
      id="share-error"
      role="alert"
      className="flex items-start gap-2 text-sm text-destructive animate-fade-in"
    >
      <StatusIcon.error size={16} className="mt-0.5 shrink-0" />
      {rateLimited ? (
        <span>
          Too many attempts.{" "}
          <span aria-hidden="true">
            Try again in <span className="font-mono">{remaining}</span>{" "}
            {remaining === 1 ? "second" : "seconds"}.
          </span>
          <span className="sr-only">{error}</span>
        </span>
      ) : (
        <span>{error}</span>
      )}
    </p>
  );

  let body: ReactNode = null;
  let wide = false;

  if (isLoading && !requiresPassword) {
    body = (
      <div className="flex items-center gap-3 p-6" role="status">
        <LoaderCircle size={18} className="animate-spin text-primary" />
        <span className="font-mono text-xs text-muted-foreground">Opening link…</span>
      </div>
    );
  } else if (error && !requiresPassword) {
    body = (
      <div className="p-5 sm:p-6">
        <span className="grid size-10 place-items-center rounded-md border border-destructive/25 bg-destructive/10 text-destructive">
          <StatusIcon.error size={18} />
        </span>
        <h1 className="mt-5 text-xl font-semibold">This link can't be opened</h1>
        <p role="alert" className="mt-1.5 text-sm text-muted-foreground">
          {rateLimited && locked ? (
            <>
              Too many requests. Try again in{" "}
              <span className="font-mono">{pluralSeconds(remaining)}</span>.
            </>
          ) : (
            error
          )}
        </p>
        {!rateLimited && (
          <p className="mt-1 text-sm text-muted-foreground">
            It may have expired or been revoked by its owner.
          </p>
        )}
        {rateLimited ? (
          <Button
            onClick={() => fetchShareInfo()}
            variant="outline"
            className="mt-6 w-full"
            disabled={locked}
          >
            {locked ? `Try again in ${remaining}s` : "Try again"}
          </Button>
        ) : (
          <Button onClick={() => navigate({ to: "/" })} variant="outline" className="mt-6 w-full">
            Go to Beamdrop
          </Button>
        )}
      </div>
    );
  } else if (requiresPassword) {
    body = (
      <div className="p-5 sm:p-6">
        <ItemHeader
          icon={<Lock size={18} />}
          tileClass="bg-primary-soft text-primary"
          name={baseName(fileInfo?.path)}
          meta="password required"
        />
        <h1 className="mt-6 text-xl font-semibold">Enter the password to open this link</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Whoever shared it set a password. Ask them if you don't have it.
        </p>
        <form onSubmit={handlePasswordSubmit} className="mt-6 space-y-4" noValidate>
          <PasswordField
            id="share-password"
            value={password}
            onChange={(v) => {
              setPassword(v);
              if (error && !rateLimited) setError(null);
            }}
            disabled={isLoading}
            autoFocus
            autoComplete="off"
            invalid={showError && !rateLimited}
            describedBy={showError ? "share-error" : undefined}
          />
          {errorLine}
          <AnimateIcon animateOnHover asChild>
            <Button type="submit" size="lg" className="w-full" disabled={isLoading || locked}>
              {isLoading ? (
                <>
                  <LoaderCircle size={16} className="animate-spin" />
                  Checking…
                </>
              ) : locked ? (
                <span>
                  Try again in <span className="font-mono">{remaining}s</span>
                </span>
              ) : (
                <>
                  Unlock
                  <ArrowRight size={16} />
                </>
              )}
            </Button>
          </AnimateIcon>
        </form>
      </div>
    );
  } else if (fileInfo?.isFile && token) {
    wide = true;
    const name = fileInfo.name || baseName(fileInfo.path);
    body = (
      <>
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <ItemHeader
            icon={getFileIcon(name, "size-5 text-current")}
            tileClass="bg-primary-soft text-primary"
            name={name}
            meta={["file", fileInfo.size, fileInfo.contentType].filter(Boolean).join(" · ")}
          />
          <DownloadButton
            busy={downloading === "__root__"}
            disabled={downloading !== null}
            onClick={() => download()}
            label="Download"
          />
        </div>
        <SharePreview fileInfo={fileInfo} token={token} password={unlockedWith} name={name} />
      </>
    );
  } else if (fileInfo?.isDir) {
    wide = true;
    const files = fileInfo.files ?? [];
    const count = files.length;
    body = (
      <>
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <ItemHeader
            icon={<Folder className="size-5" strokeWidth={1.75} />}
            tileClass="bg-primary-soft text-primary"
            name={baseName(fileInfo.path)}
            meta={`folder · ${count} item${count === 1 ? "" : "s"}`}
          />
          {count > 0 && (
            <DownloadButton
              busy={downloading === "__root__"}
              disabled={downloading !== null}
              onClick={() => download()}
              label="Download ZIP"
            />
          )}
        </div>
        {count === 0 ? (
          <div className="dot-grid border-t border-border px-5 py-10 text-center text-sm text-muted-foreground sm:px-6">
            This folder is empty.
          </div>
        ) : (
          <TooltipProvider delayDuration={300}>
            <div className="border-t border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5 sm:pl-6">Name</TableHead>
                    <TableHead className="hidden w-24 text-right sm:table-cell">Size</TableHead>
                    <TableHead className="hidden w-40 md:table-cell">Modified</TableHead>
                    <TableHead className="w-14 pr-5 sm:pr-6">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {files.map((file) => {
                    const busy = downloading === file.path;
                    const label = file.isDir
                      ? `Download ${file.name} as ZIP`
                      : `Download ${file.name}`;
                    return (
                      <TableRow key={file.path} className="group">
                        <TableCell className="max-w-0 pl-5 sm:pl-6">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {file.isDir ? (
                              <Folder
                                className="size-4 shrink-0 text-primary"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            ) : (
                              <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                                {getFileIcon(file.name, "size-4 text-current")}
                              </span>
                            )}
                            <span className="truncate text-foreground" title={file.name}>
                              {file.name}
                            </span>
                          </div>
                          <p className="mt-0.5 pl-[1.625rem] font-mono text-2xs text-muted-foreground sm:hidden">
                            {file.isDir ? "folder" : file.size} · {file.modTime}
                          </p>
                        </TableCell>
                        <TableCell className="hidden text-right font-mono text-xs text-muted-foreground sm:table-cell">
                          {file.isDir ? "—" : file.size}
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground md:table-cell">
                          {file.modTime}
                        </TableCell>
                        <TableCell className="pr-5 text-right sm:pr-6">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                onClick={() => download(file)}
                                disabled={downloading !== null}
                                aria-label={label}
                                className={cn(
                                  "touch-visible opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100",
                                  busy && "opacity-100",
                                )}
                              >
                                {busy ? (
                                  <LoaderCircle size={16} className="animate-spin" />
                                ) : (
                                  <ActionIcon.download size={16} animateOnHover />
                                )}
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>{file.isDir ? "Download as ZIP" : "Download"}</TooltipContent>
                          </Tooltip>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </TooltipProvider>
        )}
      </>
    );
  }

  return (
    <div className="min-h-dvh bg-background p-3 lg:p-4">
      <MeshPanel glyphs={SHARE_GLYPHS} className="h-44 sm:h-56">
        <div className="flex items-start justify-between gap-4 p-5 sm:p-7">
          <Logo tone="light" markClassName="size-6" wordmarkClassName="text-base text-white" />
          <span className="font-mono text-2xs tracking-wide text-white/75">shared link</span>
        </div>
      </MeshPanel>

      <main
        className={cn(
          "relative z-10 mx-auto -mt-20 w-full px-1 pb-12 sm:-mt-24",
          wide ? "max-w-3xl" : "max-w-md",
        )}
      >
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-float animate-rise-in">
          {body}
        </div>
        <p className="mt-5 text-center font-mono text-2xs text-muted-foreground">
          Shared from a self-hosted{" "}
          <a
            href="https://github.com/ekilie/beamdrop"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline-offset-2 hover:underline"
          >
            Beamdrop
          </a>{" "}
          server
        </p>
      </main>
    </div>
  );
}

function DownloadButton({
  busy,
  disabled,
  onClick,
  label,
}: {
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <AnimateIcon animateOnHover asChild>
      <Button onClick={onClick} disabled={disabled} className="w-full shrink-0 sm:w-auto">
        {busy ? (
          <LoaderCircle size={16} className="animate-spin" />
        ) : (
          <ActionIcon.download size={16} />
        )}
        {busy ? "Preparing…" : label}
      </Button>
    </AnimateIcon>
  );
}

/**
 * Inline preview of a shared file. Without a password the browser loads the
 * inline URL directly (allows media range requests and fits CSP media-src
 * 'self'); with a password the bytes are fetched with the header and shown
 * from a blob URL.
 */
function SharePreview({
  fileInfo,
  token,
  password,
  name,
}: {
  fileInfo: ShareFileInfo;
  token: string;
  password?: string;
  name: string;
}) {
  const previewType = getPreviewType(fileInfo.contentType || "");
  const needsBlob = previewType !== "unsupported" && (Boolean(password) || previewType === "pdf");
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!needsBlob) return;
    let cancelled = false;
    let created: string | null = null;
    setFailed(false);
    fetch(getInlineUrl(token), { headers: shareHeaders(password), cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setBlobUrl(created);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
      setBlobUrl(null);
    };
  }, [needsBlob, token, password]);

  const src = needsBlob ? blobUrl : getInlineUrl(token);

  if (previewType === "unsupported" || failed) {
    return (
      <div className="dot-grid flex flex-col items-center gap-3 border-t border-border px-5 py-14 text-center">
        <span className="grid size-10 place-items-center rounded-md bg-sunken text-muted-foreground">
          <FileText size={18} />
        </span>
        <p className="text-sm font-medium text-foreground">
          {failed ? "Preview couldn't be loaded" : "No preview for this file type"}
        </p>
        <p className="max-w-sm text-sm text-muted-foreground">
          {fileInfo.contentType ? (
            <>
              <span className="font-mono text-xs">{fileInfo.contentType}</span> files can't be shown
              here.{" "}
            </>
          ) : null}
          Download it to open it on your device.
        </p>
      </div>
    );
  }

  if (!src) {
    return (
      <div className="flex items-center gap-3 border-t border-border bg-sunken px-6 py-10" role="status">
        <LoaderCircle size={16} className="animate-spin text-primary" />
        <span className="font-mono text-xs text-muted-foreground">Loading preview…</span>
      </div>
    );
  }

  return (
    <div className="border-t border-border bg-sunken">
      {previewType === "image" && (
        <div className="flex items-center justify-center p-4">
          <img
            src={src}
            alt={name}
            className="max-h-[70vh] max-w-full rounded-md object-contain"
            onError={() => setFailed(true)}
          />
        </div>
      )}
      {previewType === "video" && (
        <video
          src={src}
          controls
          preload="metadata"
          className="mx-auto max-h-[70vh] w-full bg-black"
          onError={() => setFailed(true)}
        >
          Your browser can't play this video.
        </video>
      )}
      {previewType === "audio" && (
        <div className="flex justify-center px-5 py-10">
          <audio
            src={src}
            controls
            preload="metadata"
            className="w-full max-w-md"
            onError={() => setFailed(true)}
          >
            Your browser can't play this audio.
          </audio>
        </div>
      )}
      {previewType === "pdf" && (
        <iframe src={src} title={name} className="h-[75vh] w-full border-0" />
      )}
    </div>
  );
}

function ItemHeader({
  icon,
  tileClass,
  name,
  meta,
}: {
  icon: ReactNode;
  tileClass: string;
  name: string;
  meta: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className={cn("grid size-10 shrink-0 place-items-center rounded-md", tileClass)}>
        {icon}
      </span>
      <div className="min-w-0">
        <p className="truncate font-mono text-sm font-medium text-foreground" title={name}>
          {name}
        </p>
        <p className="truncate font-mono text-2xs text-muted-foreground">{meta}</p>
      </div>
    </div>
  );
}
