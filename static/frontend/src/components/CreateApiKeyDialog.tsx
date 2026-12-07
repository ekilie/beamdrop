import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api/client";
import { toApiError } from "@/lib/api/errors";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { ActionIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { FieldError, WarningCallout } from "@/components/management/ManagementKit";

interface CreateApiKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a key is created. The API keys list refreshes on its own. */
  onSuccess?: () => void;
}

interface CreateKeyRequest {
  name: string;
  permissions: string;
  bucketScope?: string;
  expiresIn?: number;
}

interface CreatedKey {
  name: string;
  accessKeyId: string;
  secretKey: string;
}

const EXPIRATION_OPTIONS = [
  { value: "never", label: "Never" },
  { value: "86400", label: "1 day" },
  { value: "604800", label: "7 days" },
  { value: "2592000", label: "30 days" },
  { value: "7776000", label: "90 days" },
  { value: "31536000", label: "1 year" },
];

const PERMISSION_OPTIONS = [
  { value: "read,write", label: "Read and write" },
  { value: "read", label: "Read only" },
  { value: "write", label: "Write only" },
];

function CredentialField({
  label,
  value,
  masked,
  onToggleMask,
}: {
  label: string;
  value: string;
  masked?: boolean;
  onToggleMask?: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium text-foreground">{label}</p>
      <div className="flex items-center gap-2">
        <code
          className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-sunken px-3 py-2 font-mono text-xs"
          aria-label={label}
        >
          {masked ? "•".repeat(Math.min(value.length, 40)) : value}
        </code>
        {onToggleMask && (
          <AnimateIcon animateOnHover asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={masked ? `Reveal ${label.toLowerCase()}` : `Hide ${label.toLowerCase()}`}
              aria-pressed={!masked}
              title={masked ? "Reveal" : "Hide"}
              onClick={onToggleMask}
            >
              <ActionIcon.preview size={16} />
            </Button>
          </AnimateIcon>
        )}
        <CopyConfirmButton value={value} label={`Copy ${label.toLowerCase()}`} iconOnly size="icon" />
      </div>
    </div>
  );
}

export function CreateApiKeyDialog({ open, onOpenChange, onSuccess }: CreateApiKeyDialogProps) {
  const uid = useId();
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState("read,write");
  const [bucketScope, setBucketScope] = useState("");
  const [expiresIn, setExpiresIn] = useState("never");
  const [createdKey, setCreatedKey] = useState<CreatedKey | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const createMutation = useMutation({
    mutationFn: (body: CreateKeyRequest) => api<CreatedKey>("/api/v1/keys", { method: "POST", json: body }),
    onSuccess: (data) => {
      setCreatedKey({ name: data.name, accessKeyId: data.accessKeyId, secretKey: data.secretKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
      onSuccess?.();
    },
    onError: (err, body) => {
      const e = toApiError(err);
      // The server rejected a value: say which, and keep the form open to fix it.
      if (e.kind === "validation") {
        if (/\bname\b/i.test(e.serverMessage ?? "")) setNameError(describeError(e));
        else setFormError(describeError(e));
        return;
      }
      notify.error(`Couldn't create API key “${body.name}”`, e);
    },
  });
  const isCreating = createMutation.isPending;

  const handleCreate = () => {
    if (isCreating || !name.trim()) return;
    setNameError(null);
    setFormError(null);
    const body: CreateKeyRequest = { name: name.trim(), permissions };
    if (bucketScope.trim()) body.bucketScope = bucketScope.trim();
    if (expiresIn !== "never") body.expiresIn = parseInt(expiresIn, 10);
    createMutation.mutate(body);
  };

  const reset = () => {
    setName("");
    setPermissions("read,write");
    setBucketScope("");
    setExpiresIn("never");
    setCreatedKey(null);
    setShowSecret(false);
    setNameError(null);
    setFormError(null);
    createMutation.reset();
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  // While the secret is on screen, only an explicit "Done" closes the dialog.
  const guardSecret = (e: Event) => {
    if (createdKey) e.preventDefault();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-lg"
        onInteractOutside={guardSecret}
        onEscapeKeyDown={guardSecret}
      >
        <DialogHeader>
          <DialogTitle>{createdKey ? "API key created" : "Create API key"}</DialogTitle>
          <DialogDescription>
            {createdKey
              ? "Copy the secret key now and store it somewhere safe."
              : "Grants access to the S3-compatible API."}
          </DialogDescription>
        </DialogHeader>

        {createdKey ? (
          <div className="space-y-5">
            <WarningCallout title="This secret is shown only once">
              Beamdrop doesn't store it in a readable form. If you lose it, revoke this key and create a new one.
            </WarningCallout>

            <div className="space-y-4">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-medium text-foreground">Name</p>
                <p className="truncate text-sm">{createdKey.name}</p>
              </div>
              <CredentialField label="Access key ID" value={createdKey.accessKeyId} />
              <CredentialField
                label="Secret key"
                value={createdKey.secretKey}
                masked={!showSecret}
                onToggleMask={() => setShowSecret((v) => !v)}
              />
            </div>

            <DialogFooter>
              <Button type="button" onClick={() => handleOpenChange(false)}>
                I've saved the secret
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              handleCreate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-name`}>Name</Label>
              <Input
                id={`${uid}-name`}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError(null);
                }}
                placeholder="CI pipeline"
                autoComplete="off"
                aria-invalid={!!nameError}
                aria-describedby={nameError ? `${uid}-name-error` : undefined}
                autoFocus
                required
              />
              <FieldError id={`${uid}-name-error`}>{nameError}</FieldError>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-perm`}>Permissions</Label>
                <Select value={permissions} onValueChange={setPermissions}>
                  <SelectTrigger id={`${uid}-perm`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PERMISSION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-exp`}>Expires</Label>
                <Select value={expiresIn} onValueChange={setExpiresIn}>
                  <SelectTrigger id={`${uid}-exp`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRATION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-scope`}>
                Bucket scope <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id={`${uid}-scope`}
                value={bucketScope}
                onChange={(e) => setBucketScope(e.target.value)}
                placeholder="All buckets"
                autoComplete="off"
                className="font-mono"
              />
            </div>

            <FieldError>{formError}</FieldError>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <AnimateIcon animateOnHover asChild>
                <Button type="submit" disabled={isCreating || !name.trim()}>
                  <ActionIcon.create size={16} />
                  {isCreating ? "Creating…" : "Create key"}
                </Button>
              </AnimateIcon>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
