import React from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  Home,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface BreadcrumbNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  className?: string;
}

export function BreadcrumbNav({
  currentPath,
  onNavigate,
  className,
}: BreadcrumbNavProps) {
  const pathParts =
    currentPath === "." ? [] : currentPath.split("/").filter(Boolean);
  const currentLabel =
    pathParts.length > 0 ? pathParts[pathParts.length - 1] : "ROOT";

  const handleNavigate = (index: number) => {
    if (index === -1) {
      onNavigate(".");
    } else {
      const newPath = pathParts.slice(0, index + 1).join("/");
      onNavigate(newPath);
    }
  };

  return (
    <div className={cn("min-w-0 w-full md:w-auto", className)}>
      {/* Mobile: a compact trigger with a vertical location menu */}
      <div className="md:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-between gap-3 h-auto px-3 py-2 font-mono"
            >
              <span className="flex min-w-0 items-center gap-2">
                {pathParts.length > 0 ? (
                  <Folder className="w-4 h-4 flex-shrink-0 text-primary" />
                ) : (
                  <Home className="w-4 h-4 flex-shrink-0 text-primary" />
                )}
                <span className="truncate text-xs font-bold uppercase tracking-wide">
                  {currentLabel}
                </span>
              </span>
              <ChevronDown className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-64 max-w-[calc(100vw-2rem)]"
          >
            <DropdownMenuLabel className="font-mono text-xs uppercase tracking-wide">
              Location
            </DropdownMenuLabel>
            <DropdownMenuItem
              onSelect={() => handleNavigate(-1)}
              className={cn(
                "gap-2 font-mono text-xs uppercase tracking-wide",
                pathParts.length === 0 && "bg-accent text-accent-foreground",
              )}
            >
              <Home className="w-4 h-4" />
              <span className="truncate">Root</span>
              {pathParts.length === 0 && (
                <Check className="ml-auto w-4 h-4" />
              )}
            </DropdownMenuItem>

            {pathParts.length > 0 && <DropdownMenuSeparator />}

            {pathParts.map((part, index) => {
              const isCurrent = index === pathParts.length - 1;

              return (
                <DropdownMenuItem
                  key={`${part}-${index}`}
                  onSelect={() => handleNavigate(index)}
                  className={cn(
                    "gap-2 font-mono text-xs",
                    isCurrent && "bg-accent text-accent-foreground",
                  )}
                  style={{ paddingLeft: `${(index + 1) * 12 + 8}px` }}
                >
                  <Folder className="w-4 h-4 flex-shrink-0" />
                  <span className="truncate">{part}</span>
                  {isCurrent && <Check className="ml-auto w-4 h-4" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Desktop: inline breadcrumbs with horizontal scrolling for deep paths */}
      <div className="hidden md:block overflow-x-auto scrollbar-thin scrollbar-thumb-muted scrollbar-track-transparent animate-fade-in">
        <nav className="flex items-center gap-1 text-sm min-w-max py-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleNavigate(-1)}
            className="flex items-center gap-2 px-3 py-2 h-auto font-mono text-xs hover:bg-muted flex-shrink-0 transition-smooth hover-lift rounded-md"
          >
            <Home className="w-4 h-4" />
            <span className="uppercase font-bold tracking-wide">ROOT</span>
          </Button>

          {pathParts.map((part, index) => (
            <React.Fragment key={`${part}-${index}`}>
              <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0 animate-fade-in" />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleNavigate(index)}
                className={cn(
                  "flex items-center gap-2 px-3 py-2 h-auto font-mono text-xs hover:bg-muted flex-shrink-0 transition-smooth hover-lift rounded-md animate-fade-in",
                  index === pathParts.length - 1 && "bg-muted/60",
                )}
                style={{ animationDelay: `${index * 50}ms` }}
                title={part}
              >
                <Folder className="w-4 h-4" />
                <span className="uppercase font-bold tracking-wide max-w-[100px] sm:max-w-[150px] truncate">
                  {part}
                </span>
              </Button>
            </React.Fragment>
          ))}
        </nav>
      </div>
    </div>
  );
}
