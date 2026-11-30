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
