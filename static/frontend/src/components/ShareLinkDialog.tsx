import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { api } from "@/lib/api/client";
import { toApiError } from "@/lib/api/errors";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ShowQr } from "@/components/watermelon/show-qr";
import { FieldError, formatDateTime, openExternal } from "@/components/management/ManagementKit";

interface ShareLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  currentPath: string;
  isDir?: boolean;
  /** Called after a link is created. The shares list refreshes on its own. */
  onCreated?: () => void;
}

const EXPIRY_PRESETS = [
  { id: "none", label: "Never" },
  { id: "1", label: "In 1 hour" },
  { id: "24", label: "In 24 hours" },
  { id: "168", label: "In 7 days" },
  { id: "720", label: "In 30 days" },
  { id: "custom", label: "Custom…" },
];

interface CreateShareRequest {
  path: string;
  password?: string;
  expiresIn?: number;
}

interface CreateShareResponse {
  url: string;
  downloadUrl: string;
  expiresAt?: string | null;
}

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
          className="font-mono text-xs"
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
  const queryClient = useQueryClient();
  const [created, setCreated] = useState<CreatedShare | null>(null);
  const [password, setPassword] = useState("");
  const [customHours, setCustomHours] = useState("");
  const [expiryPreset, setExpiryPreset] = useState("none");
  // When opened without a target (e.g. from the shares page), ask for a path.
  const pickPath = !fileName;
  const [manualPath, setManualPath] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);
  const manualTarget = manualPath.trim().replace(/^\/+/, "");

  const expiryHours = (): number => {
    if (expiryPreset === "custom") return parseFloat(customHours);
    if (expiryPreset !== "none") return parseFloat(expiryPreset);
    return NaN;
  };

  const customInvalid =
    expiryPreset === "custom" && !(parseFloat(customHours) > 0);

  const createMutation = useMutation({
    mutationFn: (body: CreateShareRequest) =>
      api<CreateShareResponse>("/api/shares", { method: "POST", json: body }),
    onSuccess: (data, body) => {
      setCreated({
        url: data.url,
        downloadUrl: data.downloadUrl,
        expiresAt: data.expiresAt || null,
        hasPassword: !!body.password,
      });
      // Don't keep the plaintext password around once the link exists.
      setPassword("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.shares.all });
      onCreated?.();
    },
    onError: (err, body) => {
      const e = toApiError(err);
      // A bad or missing path belongs next to the path field when there is one.
      if (pickPath && (e.kind === "validation" || e.kind === "not_found" || e.kind === "permission")) {
        setPathError(describeError(e));
        return;
      }
      const name = body.path.split("/").filter(Boolean).pop() || body.path;
      notify.error(`Couldn't create a share link to ${name}`, e);
    },
  });
  const isGenerating = createMutation.isPending;

  const generateShareLink = () => {
    if (isGenerating || customInvalid || (pickPath && !manualTarget)) return;
    setPathError(null);
    const filePath = pickPath
      ? manualTarget
      : currentPath === "." || !currentPath
        ? fileName
        : `${currentPath}/${fileName}`;
    const body: CreateShareRequest = { path: filePath };
    if (password) body.password = password;
    const hours = expiryHours();
    if (!Number.isNaN(hours) && hours > 0) body.expiresIn = Math.round(hours * 3600);
    createMutation.mutate(body);
  };

  const reset = () => {
    setCreated(null);
    setPassword("");
    setCustomHours("");
    setExpiryPreset("none");
    setManualPath("");
    setPathError(null);
    createMutation.reset();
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
              <span className="truncate text-sm font-medium text-foreground" title={fileName}>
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
              generateShareLink();
            }}
          >
            {pickPath && (
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-path`}>File or folder path</Label>
                <Input
                  id={`${uid}-path`}
                  placeholder="photos/2026/trip.zip"
                  value={manualPath}
                  onChange={(e) => {
                    setManualPath(e.target.value);
                    setPathError(null);
                  }}
                  aria-invalid={!!pathError}
                  aria-describedby={pathError ? `${uid}-path-error` : undefined}
                  className="font-mono"
                  autoFocus
                  required
                />
                <FieldError id={`${uid}-path-error`}>{pathError}</FieldError>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor={`${uid}-expiry`}>Expires</Label>
              <Select value={expiryPreset} onValueChange={setExpiryPreset}>
                <SelectTrigger id={`${uid}-expiry`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY_PRESETS.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
