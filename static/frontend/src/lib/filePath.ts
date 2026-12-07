/**
 * Normalize a file-manager path coming from the URL.
 *
 * Returns "." for the root directory. Invalid or traversal-like paths are
 * rejected entirely instead of being resolved, so a crafted query string can
 * never point outside the shared directory.
 */
export function normalizeFilePath(raw?: string | null): string {
  if (!raw) return ".";

  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "/") return ".";

  // Reject Windows separators and control characters outright.
  if (trimmed.includes("\\")) return ".";
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return ".";
  }

  const segments = trimmed
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");

  if (segments.length === 0) return ".";
  if (segments.some((segment) => segment === "..")) return ".";

  return segments.join("/");
}

export function getPathSegments(path: string): string[] {
  return path === "." ? [] : path.split("/").filter(Boolean);
}

/** Joins the browser's current folder ("." for root) with a child name. */
export function joinPath(currentPath: string, name: string): string {
  return !currentPath || currentPath === "." ? name : `${currentPath}/${name}`;
}

/** Parent folder of a relative path ("." for top-level entries). */
export function dirname(path: string): string {
  const segments = getPathSegments(normalizeFilePath(path));
  return segments.length <= 1 ? "." : segments.slice(0, -1).join("/");
}

/** Last segment of a relative path. */
export function basename(path: string): string {
  const segments = path.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? path;
}

/** Display form of a folder path: "/" for root, "/a/b" otherwise. */
export function displayPath(path: string): string {
  return path === "." ? "/" : `/${path}`;
}

/** Download URL for a file or folder (folders are zipped by the server). */
export function downloadUrl(path: string): string {
  return `/download?file=${encodeURIComponent(path)}`;
}

// Matches ASCII control characters (U+0000–U+001F, U+007F), invalid in names.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Client-side validation for a single file or folder name. Returns an error
 * message or null. The server validates too; this is for fast feedback.
 */
export function validateEntryName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "Enter a name.";
  if (name.includes("/") || name.includes("\\")) return "Names can't contain / or \\.";
  if (name === "." || name.includes("..")) return "Names can't be “.” or contain “..”.";
  if (CONTROL_CHARS.test(name)) return "Names can't contain control characters.";
  if (name.length > 255) return "Keep names under 255 characters.";
  return null;
}

/** Validation for a relative destination folder (move/copy). "" or "." is root. */
export function validateRelativePath(raw: string): string | null {
  const p = raw.trim();
  if (p.includes("\\")) return "Use forward slashes (/) in paths.";
  if (p.split("/").some((seg) => seg === "..")) return "Paths can't contain “..” segments.";
  if (CONTROL_CHARS.test(p)) return "Paths can't contain control characters.";
  return null;
}
