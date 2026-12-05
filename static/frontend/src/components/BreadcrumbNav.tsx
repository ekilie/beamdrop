import { Check, ChevronDown, ChevronRight, Folder } from "lucide-react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PlaceIcon } from "@/components/icons/actions";
import { cn } from "@/lib/utils";

interface BreadcrumbNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  className?: string;
}

/** Segments shown inline before the middle of a deep path folds into "…". */
const MAX_INLINE = 3;

const segmentClass =
  "h-7 max-w-[180px] gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground";

export function BreadcrumbNav({
  currentPath,
  onNavigate,
  className,
}: BreadcrumbNavProps) {
  const parts =
    currentPath === "." ? [] : currentPath.split("/").filter(Boolean);
  const lastIndex = parts.length - 1;

  const go = (index: number) =>
    onNavigate(index < 0 ? "." : parts.slice(0, index + 1).join("/"));

  // Deep paths: root / … / parent / current
  const folded = parts.length > MAX_INLINE;
  const hidden = folded ? parts.slice(0, parts.length - 2) : [];
  const visibleStart = folded ? parts.length - 2 : 0;

  const separator = (
    <ChevronRight
      aria-hidden="true"
      className="size-3.5 shrink-0 text-border-strong"
      strokeWidth={1.75}
    />
  );

  return (
    <nav aria-label="Folder path" className={cn("min-w-0", className)}>
      {/* Mobile: one trigger with the full path in a menu */}
      <div className="md:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="w-full max-w-full justify-between gap-2"
            >
              <span className="flex min-w-0 items-center gap-2">
                {parts.length ? (
                  <Folder className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
                ) : (
                  <PlaceIcon.files size={16} className="shrink-0 text-primary" />
                )}
                <span className="truncate">
                  {parts.length ? parts[lastIndex] : "Files"}
                </span>
              </span>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64 max-w-[calc(100vw-2rem)]">
            <DropdownMenuItem onSelect={() => go(-1)} className="gap-2">
              <PlaceIcon.files size={16} />
              <span className="truncate">Files</span>
              {parts.length === 0 && <Check className="ml-auto size-4" />}
            </DropdownMenuItem>
            {parts.map((part, index) => (
              <DropdownMenuItem
                key={`${part}-${index}`}
                onSelect={() => go(index)}
                className="gap-2"
                style={{ paddingLeft: `${(index + 1) * 12 + 8}px` }}
              >
                <Folder className="size-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate font-mono text-xs">{part}</span>
                {index === lastIndex && <Check className="ml-auto size-4" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Desktop: inline crumbs, middle folds into a menu on deep paths */}
      <ol className="hidden min-w-0 items-center gap-0.5 text-sm md:flex">
        <li className="shrink-0">
          <AnimateIcon animateOnHover asChild>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => go(-1)}
              aria-current={parts.length === 0 ? "page" : undefined}
              className={cn(
                segmentClass,
                parts.length === 0 && "font-medium text-foreground",
              )}
            >
              <PlaceIcon.files size={16} />
              Files
            </Button>
          </AnimateIcon>
        </li>

        {folded && (
          <li className="flex shrink-0 items-center gap-0.5">
            {separator}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Show hidden path segments"
                  className="h-7 px-2 font-mono text-muted-foreground hover:text-foreground"
                >
                  …
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-w-xs">
                {hidden.map((part, index) => (
                  <DropdownMenuItem
                    key={`${part}-${index}`}
                    onSelect={() => go(index)}
                    className="gap-2"
                  >
                    <Folder className="size-4 shrink-0" strokeWidth={1.75} />
                    <span className="truncate font-mono text-xs">{part}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        )}

        {parts.slice(visibleStart).map((part, i) => {
          const index = visibleStart + i;
          const isCurrent = index === lastIndex;
          return (
            <li
              key={`${part}-${index}`}
              className="flex min-w-0 items-center gap-0.5"
            >
                {separator}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => go(index)}
                  aria-current={isCurrent ? "page" : undefined}
                  title={part}
                  className={cn(
                    segmentClass,
                    "min-w-0 font-mono text-xs",
                    isCurrent && "font-medium text-foreground",
                  )}
                >
                  <span className="truncate">{part}</span>
                </Button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
