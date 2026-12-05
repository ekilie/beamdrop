import { useEffect, useRef, useState } from "react";
import { Folder, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ActionIcon, StatusIcon } from "@/components/icons/actions";
import { cn, formatModTime, getFileIcon, getFileTone, readErrorMessage, FOLDER_TONE } from "@/lib/utils";
import { dirname, displayPath } from "@/lib/filePath";

interface SearchResult {
  name: string;
  size: string;
  isDir: boolean;
  modTime: string;
  path: string;
}

interface AdvancedSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentPath: string;
  /** Navigate the browser to a folder path. */
  onNavigate: (path: string) => void;
  /** Open a file's preview given its full relative path. */
  onPreview: (path: string) => void;
  /** Query to start with (e.g. what was typed in the filter). */
  initialQuery?: string;
}

/**
 * Server-side search across folders (GET /search). Opened from the ⌘K
 * palette ("Search all folders…"). Results open in place: folders navigate,
 * files open the preview panel.
 */
export function AdvancedSearch({
  open,
  onOpenChange,
  currentPath,
  onNavigate,
  onPreview,
  initialQuery = "",
}: AdvancedSearchProps) {
  const [query, setQuery] = useState(initialQuery);
  const [inThisFolder, setInThisFolder] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setResults(null);
      setError(null);
      setInThisFolder(false);
    }
  }, [open, initialQuery]);

  const scope = inThisFolder && currentPath !== "." ? currentPath : ".";

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q || isSearching) return;

    setIsSearching(true);
    setError(null);
    try {
      const params = new URLSearchParams({ q });
      if (scope !== ".") params.set("path", scope);
      const response = await fetch(`/search?${params.toString()}`);
      if (!response.ok) {
        setError(await readErrorMessage(response, "Search failed."));
        setResults(null);
        return;
      }
      const data = await response.json();
      setResults(data.results ?? []);
      setActive(0);
    } catch {
      setError("Check your connection and try again.");
    } finally {
      setIsSearching(false);
    }
  };

  const openResult = (result: SearchResult) => {
    if (result.isDir) onNavigate(result.path);
    else onPreview(result.path);
    onOpenChange(false);
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (!results || results.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next =
        e.key === "ArrowDown" ? (active + 1) % results.length : (active - 1 + results.length) % results.length;
      setActive(next);
      listRef.current?.querySelectorAll("button")[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && results[active] && (e.target as HTMLElement).tagName !== "INPUT") {
      e.preventDefault();
      openResult(results[active]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-xl" onKeyDown={onListKeyDown}>
        <DialogHeader>
          <DialogTitle>Search all folders</DialogTitle>
          <DialogDescription>Match names, extensions or patterns like *.pdf or report.*</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSearch} className="space-y-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute left-3 top-1/2 flex -translate-y-1/2 text-muted-foreground">
                <ActionIcon.search size={16} />
              </span>
              <Input
                aria-label="Search query"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name"
                className="pl-9 font-mono"
                autoFocus
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Button type="submit" disabled={isSearching || !query.trim()}>
              {isSearching ? <Loader2 className="animate-spin" /> : null}
              Search
            </Button>
          </div>
          {currentPath !== "." && (
            <div className="flex items-center gap-2">
              <Switch id="search-scope" checked={inThisFolder} onCheckedChange={setInThisFolder} />
              <Label htmlFor="search-scope" className="text-sm font-normal text-muted-foreground">
                Only in <span className="font-mono text-foreground">{displayPath(currentPath)}</span>
              </Label>
            </div>
          )}
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin" aria-live="polite">
          {error && (
            <p className="flex items-center gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              <StatusIcon.error size={16} />
              {error}
            </p>
          )}

          {results && results.length === 0 && !error && (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Nothing matches “<span className="font-mono text-foreground">{query}</span>”.
            </p>
          )}

          {results && results.length > 0 && (
            <>
              <p className="eyebrow mb-1.5">
                {results.length} {results.length === 1 ? "result" : "results"}
              </p>
              <ul ref={listRef} className="space-y-0.5">
                {results.map((result, idx) => {
                  const tone = result.isDir ? FOLDER_TONE : getFileTone(result.name);
                  return (
                    <li key={`${result.path}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => openResult(result)}
                        onMouseEnter={() => setActive(idx)}
                        onFocus={() => setActive(idx)}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          idx === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                        )}
                      >
                        <span className={cn("grid size-8 shrink-0 place-items-center rounded-md", tone.tile)}>
                          {result.isDir ? (
                            <Folder className="size-4" strokeWidth={1.75} aria-hidden />
                          ) : (
                            getFileIcon(result.name, "size-4 text-current")
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">{result.name}</span>
                          <span className="block truncate font-mono text-2xs text-muted-foreground" title={result.path}>
                            {displayPath(dirname(result.path))}
                          </span>
                        </span>
                        <span className="hidden shrink-0 text-right font-mono text-2xs tabular-nums text-muted-foreground sm:block">
                          {!result.isDir && <span className="block">{result.size}</span>}
                          <span className="block">{formatModTime(result.modTime)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          {!results && !error && !isSearching && (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Results open in place: folders navigate, files open in the preview panel.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
