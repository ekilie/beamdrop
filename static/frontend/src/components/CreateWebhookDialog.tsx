import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api/client";
import { toApiError } from "@/lib/api/errors";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { ActionIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { FieldError, WarningCallout } from "@/components/management/ManagementKit";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

const EVENT_GROUPS: { group: string; prefix: string; events: { value: string; label: string }[] }[] = [
  {
    group: "Objects",
    prefix: "beamdrop.object",
    events: [
      { value: "beamdrop.object.created", label: "Created" },
      { value: "beamdrop.object.updated", label: "Updated" },
      { value: "beamdrop.object.deleted", label: "Deleted" },
    ],
  },
  {
    group: "Buckets",
    prefix: "beamdrop.bucket",
    events: [
      { value: "beamdrop.bucket.created", label: "Created" },
      { value: "beamdrop.bucket.deleted", label: "Deleted" },
    ],
  },
  {
    group: "Share links",
    prefix: "beamdrop.share",
    events: [
      { value: "beamdrop.share.created", label: "Created" },
      { value: "beamdrop.share.deleted", label: "Deleted" },
    ],
  },
  {
    group: "Presigned URLs",
    prefix: "beamdrop.presign",
    events: [
      { value: "beamdrop.presign.created", label: "Created" },
      { value: "beamdrop.presign.deleted", label: "Deleted" },
    ],
  },
];

interface CreateWebhookDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the webhook is added. The webhooks list refreshes on its own. */
  onSuccess?: () => void;
}

interface CreateWebhookRequest {
  name: string;
  url: string;
  event_types: string[];
  bucket_scope?: string;
}

const hostOf = (value: string) => {
  try {
    return new URL(value).host || value;
  } catch {
    return value; // Not a URL; the raw value still names the webhook.
  }
};

/** "All objects · Share links: created" for the events trigger. */
function summarizeEvents(selected: string[]): string {
  if (selected.length === 0) return "Choose events";
  const parts = EVENT_GROUPS.flatMap(({ group, prefix, events }) => {
    if (selected.includes(`${prefix}.*`)) return [`All ${group.toLowerCase()}`];
    const picked = events.filter((e) => selected.includes(e.value)).map((e) => e.label.toLowerCase());
    return picked.length ? [`${group}: ${picked.join(", ")}`] : [];
  });
  return parts.join(" · ");
}

function isValidUrl(value: string) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function CreateWebhookDialog({ open, onOpenChange, onSuccess }: CreateWebhookDialogProps) {
  const uid = useId();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [bucketScope, setBucketScope] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const createMutation = useMutation({
    mutationFn: (body: CreateWebhookRequest) =>
      api<{ secret?: string }>("/api/webhooks", { method: "POST", json: body }),
    onSuccess: (data, body) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.webhooks.all });
      onSuccess?.();
      if (data?.secret) {
        setCreatedSecret(data.secret);
      } else {
        notify.success(`Webhook “${body.name}” added`, { description: hostOf(body.url) });
        handleOpenChange(false);
      }
    },
    onError: (err, body) => {
      const e = toApiError(err);
      // Rejected values (e.g. a localhost or private address) are explained
      // next to the field, with the dialog left open to fix them.
      if (e.kind === "validation") {
        if (/\burl\b/i.test(e.serverMessage ?? "")) setUrlError(describeError(e));
        else setFormError(describeError(e));
        return;
      }
      notify.error(`Couldn't add a webhook for ${hostOf(body.url)}`, e);
    },
  });
  const isSubmitting = createMutation.isPending;

  const urlValid = isValidUrl(url.trim());
  const canSubmit = urlValid && selectedEvents.length > 0 && !isSubmitting;

  const toggleEvent = (event: string) =>
    setSelectedEvents((prev) => (prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]));

  const toggleWildcard = (prefix: string) => {
    const wildcard = `${prefix}.*`;
    setSelectedEvents((prev) =>
      prev.includes(wildcard)
        ? prev.filter((e) => e !== wildcard)
        : // The wildcard subsumes the group's specific events.
          [...prev.filter((e) => !e.startsWith(`${prefix}.`)), wildcard],
    );
  };

  const handleCreate = () => {
    if (!canSubmit) return;
    setUrlError(null);
    setFormError(null);
    createMutation.mutate({
      name: name.trim() || "webhook",
      url: url.trim(),
      event_types: selectedEvents,
      bucket_scope: bucketScope.trim() || undefined,
    });
  };

  const reset = () => {
    setName("");
    setUrl("");
    setBucketScope("");
    setSelectedEvents([]);
    setCreatedSecret(null);
    setUrlError(null);
    setFormError(null);
    createMutation.reset();
  };

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  const guardSecret = (e: Event) => {
    if (createdSecret) e.preventDefault();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
        onInteractOutside={guardSecret}
        onEscapeKeyDown={guardSecret}
      >
        {createdSecret ? (
          <>
            <DialogHeader>
              <DialogTitle>Webhook added</DialogTitle>
              <DialogDescription>
                Use this secret to verify the signature on each delivery.
              </DialogDescription>
            </DialogHeader>
            <WarningCallout title="This secret is shown only once">
              Copy it now. If you lose it, rotate the secret from the webhook's details.
            </WarningCallout>
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-foreground">Signing secret</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-sunken px-3 py-2 font-mono text-xs">
                  {createdSecret}
                </code>
                <CopyConfirmButton value={createdSecret} label="Copy secret" iconOnly size="icon" />
              </div>
            </div>
            <DialogFooter>
              <Button onClick={() => handleOpenChange(false)}>I've saved the secret</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="grid gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              handleCreate();
            }}
          >
            <DialogHeader>
              <DialogTitle>Add webhook</DialogTitle>
              <DialogDescription>Beamdrop will POST a signed JSON event to this URL.</DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-url`}>Endpoint URL</Label>
              <Input
                id={`${uid}-url`}
                type="url"
                inputMode="url"
                placeholder="https://example.com/hooks/beamdrop"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setUrlError(null);
                }}
                aria-invalid={(url.trim() !== "" && !urlValid) || !!urlError}
                aria-describedby={urlError ? `${uid}-url-error` : undefined}
                className="font-mono"
                autoFocus
                required
              />
              {url.trim() !== "" && !urlValid ? (
                <p className="text-xs text-destructive">Enter a full http:// or https:// URL.</p>
              ) : (
                <FieldError id={`${uid}-url-error`}>{urlError}</FieldError>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-name`}>
                  Name <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id={`${uid}-name`}
                  placeholder="webhook"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-scope`}>
                  Bucket scope <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id={`${uid}-scope`}
                  placeholder="All buckets"
                  value={bucketScope}
                  onChange={(e) => setBucketScope(e.target.value)}
                  autoComplete="off"
                  className="font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-events`}>Events</Label>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    id={`${uid}-events`}
                    type="button"
                    variant="outline"
                    className="w-full justify-between px-3 font-normal"
                  >
                    <span className={cn("truncate", selectedEvents.length === 0 && "text-muted-foreground")}>
                      {summarizeEvents(selectedEvents)}
                    </span>
                    <ChevronDown className="size-4 shrink-0 opacity-60" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-h-80 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto">
                  {EVENT_GROUPS.map(({ group, prefix, events }, gi) => {
                    const all = selectedEvents.includes(`${prefix}.*`);
                    return (
                      <DropdownMenuGroup key={group}>
                        {gi > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{group}</DropdownMenuLabel>
                        <DropdownMenuCheckboxItem
                          checked={all}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={() => toggleWildcard(prefix)}
                        >
                          All {group.toLowerCase()}
                        </DropdownMenuCheckboxItem>
                        {events.map((evt) => (
                          <DropdownMenuCheckboxItem
                            key={evt.value}
                            checked={all || selectedEvents.includes(evt.value)}
                            disabled={all}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={() => toggleEvent(evt.value)}
                          >
                            {evt.label}
                          </DropdownMenuCheckboxItem>
                        ))}
                      </DropdownMenuGroup>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <FieldError>{formError}</FieldError>

            <p className="text-xs text-muted-foreground">
              A signing secret is generated for you and shown once after the webhook is added.
            </p>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <AnimateIcon animateOnHover asChild>
                <Button type="submit" disabled={!canSubmit}>
                  <ActionIcon.create size={16} />
                  {isSubmitting ? "Adding…" : "Add webhook"}
                </Button>
              </AnimateIcon>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
