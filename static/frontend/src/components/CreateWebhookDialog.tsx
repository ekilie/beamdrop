import { useId, useState } from "react";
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
import { toast } from "@/hooks/use-toast";
import { ActionIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { WarningCallout } from "@/components/management/ManagementKit";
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
  onSuccess: () => void;
}

function EventChip({
  pressed,
  disabled,
  onClick,
  children,
  title,
}: {
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        "h-7 rounded-md border px-2.5 text-[13px] font-medium transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card",
        "disabled:cursor-not-allowed disabled:opacity-50",
        pressed
          ? "border-primary/40 bg-primary-soft text-primary"
          : "border-border-strong bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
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
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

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

  const handleCreate = async () => {
    if (!canSubmit) return;
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || "webhook",
          url: url.trim(),
          event_types: selectedEvents,
          bucket_scope: bucketScope.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error?.message || "Couldn't create webhook");
      }
      const data = await res.json();
      onSuccess();
      if (data.secret) {
        setCreatedSecret(data.secret);
      } else {
        toast({ title: "Webhook added" });
        handleOpenChange(false);
      }
    } catch (error) {
      toast({
        title: "Couldn't create webhook",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const reset = () => {
    setName("");
    setUrl("");
    setBucketScope("");
    setSelectedEvents([]);
    setCreatedSecret(null);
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
                <code className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-sunken px-3 py-2 font-mono text-[13px]">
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
              void handleCreate();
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
                onChange={(e) => setUrl(e.target.value)}
                aria-invalid={url.trim() !== "" && !urlValid}
                className="font-mono"
                autoFocus
                required
              />
              {url.trim() !== "" && !urlValid && (
                <p className="text-xs text-destructive">Enter a full http:// or https:// URL.</p>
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

            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-medium text-foreground">
                Events{" "}
                {selectedEvents.length > 0 && (
                  <span className="font-mono text-xs font-normal text-muted-foreground">
                    {selectedEvents.length} selected
                  </span>
                )}
              </legend>
              {EVENT_GROUPS.map(({ group, prefix, events }) => {
                const all = selectedEvents.includes(`${prefix}.*`);
                return (
                  <div key={group} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                    <p className="eyebrow w-28 shrink-0">{group}</p>
                    <div className="flex flex-wrap gap-1.5">
                      <EventChip pressed={all} onClick={() => toggleWildcard(prefix)} title={`${prefix}.*`}>
                        All
                      </EventChip>
                      {events.map((evt) => (
                        <EventChip
                          key={evt.value}
                          pressed={all || selectedEvents.includes(evt.value)}
                          disabled={all}
                          onClick={() => toggleEvent(evt.value)}
                          title={evt.value}
                        >
                          {evt.label}
                        </EventChip>
                      ))}
                    </div>
                  </div>
                );
              })}
            </fieldset>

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
