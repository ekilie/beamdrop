import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import React from "react";
import {
  Database,
  FileArchive,
  FileAudio,
  FileCode,
  FileCog,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  FileType,
  FileVideo,
  type LucideIcon,
} from "lucide-react";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/* ------------------------------------------------------------------ */
/* File categories                                                     */
/* ------------------------------------------------------------------ */

export type FileCategory =
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "code"
  | "data"
  | "document"
  | "spreadsheet"
  | "other";

const EXT_CATEGORY: Record<string, FileCategory> = {};
const register = (category: FileCategory, exts: string[]) =>
  exts.forEach((e) => (EXT_CATEGORY[e] = category));

register("image", ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "tif", "tiff"]);
register("video", ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v"]);
register("audio", ["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus"]);
register("archive", ["zip", "rar", "tar", "gz", "tgz", "7z", "bz2", "xz", "zst", "iso", "dmg"]);
register("code", [
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "java", "go", "php", "rb", "html", "htm",
  "css", "scss", "sass", "less", "c", "cpp", "cc", "cxx", "hpp", "h", "rs", "vue", "svelte",
  "kt", "kts", "swift", "sh", "bash", "zsh", "fish", "ps1", "lua", "dart", "scala", "ex", "exs",
  "dockerfile", "makefile", "gitignore", "gitattributes",
]);
register("data", ["json", "xml", "yml", "yaml", "toml", "ini", "env", "conf", "sql", "db", "sqlite", "lock"]);
register("document", ["pdf", "doc", "docx", "odt", "rtf", "txt", "md", "markdown", "log", "ppt", "pptx", "key", "epub"]);
register("spreadsheet", ["xls", "xlsx", "ods", "csv", "tsv"]);

/** Lower-cased extension; ".gitignore" returns "gitignore", "Dockerfile" returns "dockerfile". */
export const getFileExtension = (filename: string): string => {
  const base = filename.split("/").pop() ?? filename;
  const idx = base.lastIndexOf(".");
  if (idx === -1) return base.toLowerCase();
  return base.slice(idx + 1).toLowerCase();
};

export const getFileCategory = (filename: string): FileCategory =>
  EXT_CATEGORY[getFileExtension(filename)] ?? "other";

export const isImageFile = (filename: string): boolean =>
  ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "avif"].includes(getFileExtension(filename));

/**
 * Token-based tones per category. `icon` is the glyph colour, `tile` the
 * tinted square behind it. No brand/rainbow colours: everything maps onto the
 * design-system semantic tokens.
 */
export const FILE_CATEGORY_TONE: Record<FileCategory, { icon: string; tile: string }> = {
  image: { icon: "text-info", tile: "bg-info/10 text-info" },
  video: { icon: "text-warning", tile: "bg-warning/10 text-warning" },
  audio: { icon: "text-warning", tile: "bg-warning/10 text-warning" },
  archive: { icon: "text-muted-foreground", tile: "bg-muted text-muted-foreground" },
  code: { icon: "text-success", tile: "bg-success/10 text-success" },
  data: { icon: "text-success", tile: "bg-success/10 text-success" },
  document: { icon: "text-primary", tile: "bg-primary-soft text-primary" },
  spreadsheet: { icon: "text-primary", tile: "bg-primary-soft text-primary" },
  other: { icon: "text-muted-foreground", tile: "bg-muted text-muted-foreground" },
};

export const getFileTone = (filename: string) => FILE_CATEGORY_TONE[getFileCategory(filename)];

/** Tile classes for folders (copper, the brand's "home" colour). */
export const FOLDER_TONE = { icon: "text-primary", tile: "bg-primary-soft text-primary" };

const glyphFor = (filename: string): LucideIcon => {
  switch (getFileExtension(filename)) {
    case "json":
      return FileJson;
    case "sql":
    case "db":
    case "sqlite":
      return Database;
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
    case "ps1":
      return FileTerminal;
    case "yml":
    case "yaml":
    case "toml":
    case "ini":
    case "env":
    case "conf":
    case "dockerfile":
    case "makefile":
    case "gitignore":
    case "gitattributes":
      return FileCog;
    case "ttf":
    case "otf":
    case "woff":
    case "woff2":
      return FileType;
  }
  switch (getFileCategory(filename)) {
    case "image":
      return FileImage;
    case "video":
      return FileVideo;
    case "audio":
      return FileAudio;
    case "archive":
      return FileArchive;
    case "code":
    case "data":
      return FileCode;
    case "spreadsheet":
      return FileSpreadsheet;
    default:
      return FileText;
  }
};

/**
 * Returns a file-type glyph coloured by category (via design tokens).
 * `className` is merged last, so callers can override size or colour
 * (e.g. pass `text-current` to inherit the parent's colour).
 */
export const getFileIcon = (filename: string, className: string = "size-4"): React.ReactElement => {
  const Icon = glyphFor(filename);
  return React.createElement(Icon, {
    className: cn("shrink-0", getFileTone(filename).icon, className || "size-4"),
    strokeWidth: 1.75,
    "aria-hidden": true,
  });
};

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

/**
 * Extracts a human message from any of the backend's error shapes:
 * `{ error: { message } }` (structured), `{ error: "..." }` (legacy) or `{ message }`.
 */
export const extractErrorMessage = (body: unknown, fallback: string): string => {
  if (!body || typeof body !== "object") return fallback;
  const b = body as { error?: unknown; message?: unknown };
  if (typeof b.error === "string" && b.error) return b.error;
  if (b.error && typeof b.error === "object") {
    const m = (b.error as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  if (typeof b.message === "string" && b.message) return b.message;
  return fallback;
};

export const describeHttpError = (
  status: number,
  body: unknown,
  fallback: string,
  retryAfter?: string | null,
): string => {
  if (status === 413) {
    return extractErrorMessage(body, "File is too large for this server's upload limit.");
  }
  if (status === 429) {
    const secs = retryAfter ? parseInt(retryAfter, 10) : NaN;
    return Number.isFinite(secs) && secs > 0
      ? `Too many requests. Try again in ${secs}s.`
      : "Too many requests. Wait a moment and try again.";
  }
  return extractErrorMessage(body, fallback);
};

/** Reads a failed Response and returns a friendly message (handles 413/429). */
export const readErrorMessage = async (response: Response, fallback: string): Promise<string> => {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    /* non-JSON body */
  }
  return describeHttpError(response.status, body, fallback, response.headers.get("Retry-After"));
};

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

/** Bytes → "1.2 MB" (binary units, compact). */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return "–";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
};

/** Parses the server's human size ("1.5 MB") back to bytes for sorting. */
export const parseSize = (size: string): number => {
  const [num, unit = "B"] = (size ?? "").trim().split(/\s+/);
  const n = parseFloat(num);
  if (!Number.isFinite(n)) return 0;
  const pow = ["B", "KB", "MB", "GB", "TB"].indexOf(unit.toUpperCase());
  return n * Math.pow(1024, Math.max(0, pow));
};

/**
 * Parses the server's "2006-01-02 15:04:05" (local time) or RFC 3339 into a
 * Date. Swapping the space for "T" keeps Safari from returning Invalid Date.
 */
export const parseModTime = (raw: string): Date => new Date((raw ?? "").trim().replace(" ", "T"));

/** Short, locale-aware date for table cells; falls back to the raw string. */
export const formatModTime = (raw: string): string => {
  const d = parseModTime(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? { hour: "2-digit", minute: "2-digit" } : { year: "numeric" }),
  });
};
