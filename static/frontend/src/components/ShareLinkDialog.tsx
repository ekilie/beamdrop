import { useId, useState } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/hooks/use-toast";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { ContinuousTabs } from "@/components/watermelon/continuous-tabs";
import { ShowQr } from "@/components/watermelon/show-qr";
import { formatDateTime, openExternal } from "@/components/management/ManagementKit";

interface ShareLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  currentPath: string;
  isDir?: boolean;
  /** Called after a link is created (e.g. to refresh a list). */
  onCreated?: () => void;
}

const EXPIRY_PRESETS = [
  { id: "none", label: "Never" },
  { id: "1", label: "1h" },
  { id: "24", label: "24h" },
  { id: "168", label: "7d" },
  { id: "720", label: "30d" },
  { id: "custom", label: "Custom" },
];

interface CreatedShare {
  url: string;
  downloadUrl: string;
  expiresAt: string | null;
  hasPassword: boolean;
}

/** Field with a mono read-only value and an inline copy button. */
function LinkField({ id, label, value, extra }: { id: string; label: string; value: string; extra?: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          readOnly
          onFocus={(e) => e.currentTarget.select()}
          className="font-mono text-[13px]"
        />
        <CopyConfirmButton value={value} label={`Copy ${label.toLowerCase()}`} iconOnly size="icon" />
        {extra}
      </div>
    </div>
  );
}

export function ShareLinkDialog({
  open,
  onOpenChange,
  fileName,
  currentPath,
  isDir = false,
  onCreated,
}: ShareLinkDialogProps) {
  const uid = useId();
  const [created, setCreated] = useState<CreatedShare | null>(null);
  const [password, setPassword] = useState("");
  const [customHours, setCustomHours] = useState("");
  const [expiryPreset, setExpiryPreset] = useState("none");
  const [isGenerating, setIsGenerating] = useState(false);
  // When opened without a target (e.g. from the shares page), ask for a path.
  const pickPath = !fileName;
  const [manualPath, setManualPath] = useState("");
  const manualTarget = manualPath.trim().replace(/^\/+/, "");

  const expiryHours = (): number => {
    if (expiryPreset === "custom") return parseFloat(customHours);
    if (expiryPreset !== "none") return parseFloat(expiryPreset);
    return NaN;
  };

  const customInvalid =
    expiryPreset === "custom" && !(parseFloat(customHours) > 0);

  const generateShareLink = async () => {
    if (customInvalid || (pickPath && !manualTarget)) return;
    setIsGenerating(true);
    try {
      const filePath = pickPath
        ? manualTarget
        : currentPath === "." || !currentPath
          ? fileName
          : `${currentPath}/${fileName}`;
      const body: { path: string; password?: string; expiresIn?: number } = { path: filePath };
      if (password) body.password = password;
      const hours = expiryHours();
      if (!Number.isNaN(hours) && hours > 0) body.expiresIn = Math.round(hours * 3600);

      const response = await fetch("/api/shares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("create failed");

      const data = await response.json();
      setCreated({
        url: data.url,
        downloadUrl: data.downloadUrl,
        expiresAt: data.expiresAt || null,
        hasPassword: !!password,
      });
      // Don't keep the plaintext password around once the link exists.
      setPassword("");
      onCreated?.();
    } catch {
      toast({
        title: "Couldn't create share link",
        description: "Check your connection and try again.",
        variant: "destructive",
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const reset = () => {
    setCreated(null);
    setPassword("");
    setCustomHours("");
    setExpiryPreset("none");
    setManualPath("");
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const TargetIcon = isDir ? ActionIcon.newFolder : PlaceIcon.files;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{created ? "Share link ready" : "New share link"}</DialogTitle>
          {pickPath ? (
            <DialogDescription>
              {created ? manualTarget : "Share a file or folder by its path in your storage."}
            </DialogDescription>
          ) : (
            <DialogDescription className="flex min-w-0 items-center gap-1.5">
              <TargetIcon size={14} className="shrink-0" />
              <span className="truncate font-mono text-[13px] text-foreground" title={fileName}>
                {fileName}
              </span>
            </DialogDescription>
          )}
        </DialogHeader>

        {!created ? (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void generateShareLink();
            }}
          >
            {pickPath && (
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-path`}>File or folder path</Label>
                <Input
                  id={`${uid}-path`}
                  placeholder="photos/2026/trip.zip"
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                  className="font-mono"
                  autoFocus
                  required
                />
              </div>
            )}

            <div className="space-y-2">
              <p id={`${uid}-expiry`} className="text-sm font-medium text-foreground">
                Expires
              </p>
              <ContinuousTabs
                aria-label="Link expiry"
                tabs={EXPIRY_PRESETS}
                activeId={expiryPreset}
                onChange={setExpiryPreset}
                className="flex w-full [&>button]:flex-1"
              />
              {expiryPreset === "custom" && (
                <div className="flex items-center gap-2 pt-1">
                  <Input
                    id={`${uid}-hours`}
                    type="number"
                    inputMode="decimal"
                    min="1"
                    placeholder="48"
                    aria-label="Hours until expiry"
                    aria-invalid={customHours !== "" && customInvalid}
                    value={customHours}
                    onChange={(e) => setCustomHours(e.target.value)}
                    className="w-28 font-mono"
                    autoFocus
                  />
                  <span className="text-sm text-muted-foreground">hours</span>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-password`}>
                Password <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id={`${uid}-password`}
                type="password"
                autoComplete="new-password"
                placeholder="Leave empty for anyone with the link"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <AnimateIcon animateOnHover asChild>
                <Button type="submit" disabled={isGenerating || customInvalid || (pickPath && !manualTarget)}>
                  <ActionIcon.copyLink size={16} />
                  {isGenerating ? "Creating…" : "Create link"}
                </Button>
              </AnimateIcon>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-5">
            <LinkField
              id={`${uid}-share`}
              label="Share link"
              value={created.url}
              extra={
                <AnimateIcon animateOnHover asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Open share link"
                    title="Open share link"
                    onClick={() => openExternal(created.url)}
                  >
                    <ActionIcon.openExternal size={16} />
                  </Button>
                </AnimateIcon>
              }
            />
            <LinkField id={`${uid}-download`} label="Direct download" value={created.downloadUrl} />

            <div className="flex flex-wrap items-center gap-2">
              {created.hasPassword && (
                <Badge variant="info">
                  <ActionIcon.protect size={12} />
                  Password
                </Badge>
              )}
              <Badge variant={created.expiresAt ? "warning" : "outline"}>
                {created.expiresAt ? `Expires ${formatDateTime(created.expiresAt)}` : "No expiry"}
              </Badge>
            </div>

            {created.hasPassword && (
              <p className="text-xs text-muted-foreground">
                Recipients are asked for the password. For scripted downloads, append{" "}
                <code className="rounded-sm bg-muted px-1 font-mono">?pwd=…</code> to the download link.
              </p>
            )}

            <ShowQr value={created.url} />

            <DialogFooter>
              <Button type="button" onClick={() => handleOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
