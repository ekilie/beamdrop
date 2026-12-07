import { Button } from "@/components/ui/button";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { AnimateIcon } from "@animate-ui/react/icons";

interface EmptyStateProps {
  searchTerm?: string;
  onUploadClick?: () => void;
  onClearSearch?: () => void;
  /** True when the folder only holds hidden (dot) files. */
  hiddenCount?: number;
  onShowHidden?: () => void;
}

/**
 * Dotted-grid empty state: one sentence and the view's primary action.
 */
export const EmptyState: React.FC<EmptyStateProps> = ({
  searchTerm,
  onUploadClick,
  onClearSearch,
  hiddenCount = 0,
  onShowHidden,
}) => {
  const filtering = !!searchTerm?.trim();

  return (
    <div className="dot-grid flex animate-fade-in flex-col items-center justify-center rounded-lg px-6 py-16 text-center">
      <span className="mb-4 grid size-12 place-items-center rounded-lg border border-border bg-card text-muted-foreground shadow-subtle">
        {filtering ? <ActionIcon.search size={22} /> : <PlaceIcon.files size={22} />}
      </span>

      {filtering ? (
        <>
          <h3 className="font-display text-lg font-semibold text-foreground">No matches</h3>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            Nothing in this folder matches “<span className="font-mono text-foreground">{searchTerm}</span>”.
          </p>
          {onClearSearch && (
            <Button variant="outline" size="sm" className="mt-5" onClick={onClearSearch}>
              Clear filter
            </Button>
          )}
        </>
      ) : (
        <>
          <h3 className="font-display text-lg font-semibold text-foreground">This folder is empty</h3>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            Drop files anywhere on this page, or upload from your device.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {onUploadClick && (
              <AnimateIcon animateOnHover asChild>
                <Button onClick={onUploadClick}>
                  <ActionIcon.upload size={16} />
                  Upload files
                </Button>
              </AnimateIcon>
            )}
            {hiddenCount > 0 && onShowHidden && (
              <Button variant="ghost" size="sm" onClick={onShowHidden}>
                Show {hiddenCount} hidden {hiddenCount === 1 ? "item" : "items"}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
};
