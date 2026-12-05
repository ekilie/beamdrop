import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FileUploadModule } from "@/components/FileUploadModule";
import { toast } from "@/hooks/use-toast";
import { displayPath } from "@/lib/filePath";

interface FileUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentPath?: string;
  onUploadComplete?: () => void;
  /** Files dropped on the page; enqueued and uploaded straight away. */
  droppedFiles?: File[];
}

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
  const handleUploadSuccess = (count: number) => {
    toast({
      title: count === 1 ? "File uploaded" : `${count} files uploaded`,
      description: `Saved to ${displayPath(currentPath)}`,
    });
    onUploadComplete?.();
  };

  return (
    // Closing mid-upload is fine: requests keep running and the success
    // toast + refresh still fire when they finish.
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Upload files</DialogTitle>
          <DialogDescription>
            Files go to <span className="font-mono text-foreground">{displayPath(currentPath)}</span>.
          </DialogDescription>
        </DialogHeader>
        <FileUploadModule
          onUploadSuccess={handleUploadSuccess}
          currentPath={currentPath}
          initialFiles={droppedFiles}
          autoStart
        />
      </DialogContent>
    </Dialog>
  );
}
