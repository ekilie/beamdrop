import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FileUploadModule, type UploadBatchResult } from "@/components/FileUploadModule";
import { describeError, describeFailures, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { displayPath } from "@/lib/filePath";

interface FileUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentPath?: string;
  /** Optional extra hook after files land; the folder listing refreshes itself. */
  onUploadComplete?: () => void;
  /** Files dropped on the page; enqueued and uploaded straight away. */
  droppedFiles?: File[];
}

/** "a.txt: reason" for one failure, "a.txt, b.txt and 2 more: reason" for several. */
/**
 * Upload queue modal. Opened from the "New" split button, the empty state,
 * or by dropping files anywhere on the file browser.
 */
export function FileUploadDialog({
  open,
  onOpenChange,
  currentPath = ".",
  onUploadComplete,
  droppedFiles,
}: FileUploadDialogProps) {
  const queryClient = useQueryClient();
  // Read at completion time: the queue rows show failures only while open.
  const openRef = useRef(open);
  openRef.current = open;

  const handleBatchComplete = ({ total, succeeded, failures }: UploadBatchResult) => {
    const where = displayPath(currentPath);
    if (succeeded > 0) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.files.all });
      onUploadComplete?.();
    }

    // Cancelled rows and an expired session (announced by the auth context)
    // need no toast of their own.
    const reportable = failures.filter((f) => f.error.kind !== "aborted" && f.error.kind !== "session");

    if (reportable.length === 0) {
      if (succeeded > 0) {
        notify.success(succeeded === 1 ? `Uploaded 1 file to ${where}` : `Uploaded ${succeeded} files to ${where}`);
      }
    } else if (succeeded > 0) {
      notify.warning(`Uploaded ${succeeded} of ${total} files to ${where}`, {
        description: openRef.current
          ? "The rest are still in the queue. Retry them from there."
          : `Couldn't upload ${describeFailures(reportable)}`,
      });
    } else if (!openRef.current) {
      // While the dialog is open each failed row explains itself; once it's
      // closed (uploads keep running) this toast is the only report left.
      notify.error(
        reportable.length === 1 ? `Couldn't upload ${reportable[0].name}` : `Couldn't upload ${reportable.length} files`,
        reportable[0].error,
        reportable.length > 1 ? { description: describeFailures(reportable) } : {},
      );
    }
  };

  return (
    // Closing mid-upload is fine: requests keep running and the toast +
    // refresh still fire when they finish.
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Upload files</DialogTitle>
          <DialogDescription>
            Files go to <span className="font-mono text-foreground">{displayPath(currentPath)}</span>.
          </DialogDescription>
        </DialogHeader>
        <FileUploadModule
          onBatchComplete={handleBatchComplete}
          currentPath={currentPath}
          initialFiles={droppedFiles}
          autoStart
        />
      </DialogContent>
    </Dialog>
  );
}
