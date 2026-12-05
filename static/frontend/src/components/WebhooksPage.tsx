import { useCallback, useEffect, useRef, useState } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { toast } from "@/hooks/use-toast";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { ActionIcon, PlaceIcon, StatusIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { CreateWebhookDialog } from "./CreateWebhookDialog";
import {
  CLICKABLE_ROW_CLASS,
  DESTRUCTIVE_ITEM_CLASS,
  DetailList,
  DetailRow,
  EmptyPanel,
  IconAction,
  InlineError,
  OverflowMenu,
  PageHeader,
  ROW_ACTIONS_CLASS,
  SHEET_CLASS,
  SectionLabel,
  SkeletonRows,
  StatusBadge,
  WarningCallout,
  formatDateTime,
  formatRelative,
  rowKeyHandler,
} from "@/components/management/ManagementKit";

interface Webhook {
  id: number;
  name: string;
  targetUrl: string;
  enabled: boolean;
  eventTypes: string;
  bucketScope?: string;
  createdAt: string;
  updatedAt: string;
  lastDeliveryAt?: string;
  lastError?: string;
}

interface Delivery {
  id: number;
  webhookId: number;
  eventId: string;
  status: string;
  attemptCount: number;
  lastHttpStatus?: number;
  lastError?: string;
  lastDurationMs?: number;
  createdAt: string;
  deliveredAt?: string;
}

const webhookPath = (id: number, sub = "") =>
  `/api/webhooks/${encodeURIComponent(String(id))}${sub ? `/${sub}` : ""}`;

function parseEventTypes(eventTypes: string): string[] {
  try {
    const parsed = JSON.parse(eventTypes);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const shortEvent = (evt: string) => evt.replace(/^beamdrop\./, "");

function DeliveryBadge({ status }: { status: string }) {
  switch (status) {
    case "delivered":
      return <Badge variant="success">Delivered</Badge>;
    case "failed":
      return <Badge variant="destructive">Failed</Badge>;
    case "dead_letter":
      return <Badge variant="destructive">Dead letter</Badge>;
    case "pending":
      return <Badge variant="warning">Pending</Badge>;
    case "delivering":
      return <Badge variant="info">Delivering</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

export function WebhooksPage() {
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [toDelete, setToDelete] = useState<Webhook | null>(null);
  const [toRotate, setToRotate] = useState<Webhook | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const testTimer = useRef<number | undefined>(undefined);

  const selected = webhooks.find((w) => w.id === selectedId) ?? null;

  const fetchWebhooks = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      const res = await fetch("/api/webhooks");
      if (!res.ok) throw new Error("list failed");
      const data = await res.json();
      setWebhooks(data.webhooks || []);
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const fetchDeliveries = useCallback(async (id: number) => {
    setDeliveriesLoading(true);
    try {
      const res = await fetch(webhookPath(id, "deliveries"));
      if (!res.ok) throw new Error("deliveries failed");
      const data = await res.json();
      setDeliveries(data.deliveries || []);
    } catch {
      setDeliveries([]);
      toast({ title: "Couldn't load deliveries", variant: "destructive" });
    } finally {
      setDeliveriesLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchWebhooks();
    return () => window.clearTimeout(testTimer.current);
  }, [fetchWebhooks]);

  useEffect(() => {
    if (selectedId == null) {
      setDeliveries([]);
      return;
    }
    void fetchDeliveries(selectedId);
  }, [selectedId, fetchDeliveries]);

  const copyUrl = async (wh: Webhook) => {
    try {
      await copyText(wh.targetUrl);
      toast({ title: "Endpoint URL copied" });
    } catch {
      toast({ title: "Couldn't copy", description: "The browser blocked clipboard access.", variant: "destructive" });
    }
  };

  const toggleEnabled = async (wh: Webhook) => {
    try {
      const res = await fetch(webhookPath(wh.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !wh.enabled }),
      });
      if (!res.ok) throw new Error("update failed");
      setWebhooks((prev) => prev.map((w) => (w.id === wh.id ? { ...w, enabled: !wh.enabled } : w)));
      toast({ title: wh.enabled ? "Webhook disabled" : "Webhook enabled", description: wh.name });
    } catch {
      toast({ title: "Couldn't update webhook", variant: "destructive" });
    }
  };

  const sendTest = async (wh: Webhook) => {
    try {
      const res = await fetch(webhookPath(wh.id, "test"), { method: "POST" });
      if (!res.ok) throw new Error("test failed");
      toast({ title: "Test event queued", description: wh.name });
      if (selectedId === wh.id) {
        window.clearTimeout(testTimer.current);
        testTimer.current = window.setTimeout(() => void fetchDeliveries(wh.id), 2000);
      }
    } catch {
      toast({ title: "Couldn't send test event", variant: "destructive" });
    }
  };

  const rotateSecret = async () => {
    const wh = toRotate;
    if (!wh) return;
    try {
      const res = await fetch(webhookPath(wh.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rotate_secret: true }),
      });
      if (!res.ok) throw new Error("rotate failed");
      const data = await res.json();
      if (data.secret) setRotatedSecret(data.secret);
    } catch {
      toast({ title: "Couldn't rotate secret", variant: "destructive" });
    } finally {
      setToRotate(null);
    }
  };

  const remove = async () => {
    const wh = toDelete;
    if (!wh) return;
    try {
      const res = await fetch(webhookPath(wh.id), { method: "DELETE" });
      if (!res.ok) throw new Error("delete failed");
      toast({ title: "Webhook deleted", description: wh.name });
      setWebhooks((prev) => prev.filter((w) => w.id !== wh.id));
      if (selectedId === wh.id) setSelectedId(null);
    } catch {
      toast({ title: "Couldn't delete webhook", variant: "destructive" });
    } finally {
      setToDelete(null);
    }
  };

  const addButton = (
    <AnimateIcon animateOnHover asChild>
      <Button onClick={() => setCreateOpen(true)}>
        <ActionIcon.create size={16} />
        Add webhook
      </Button>
    </AnimateIcon>
  );

  const menuItems = (wh: Webhook, inPanel = false) => (
    <>
      {!inPanel && (
        <DropdownMenuItem onSelect={() => setSelectedId(wh.id)}>
          <ActionIcon.details size={16} />
          Open details
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => void copyUrl(wh)}>
        <ActionIcon.copy size={16} />
        Copy endpoint URL
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void sendTest(wh)}>
        <ActionIcon.sendTest size={16} />
        Send test event
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void toggleEnabled(wh)}>
        <ActionIcon.toggleEnabled size={16} />
        {wh.enabled ? "Disable" : "Enable"}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => setToRotate(wh)}>
        <ActionIcon.rotateKey size={16} />
        Rotate signing secret
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={DESTRUCTIVE_ITEM_CLASS} onSelect={() => setToDelete(wh)}>
        <ActionIcon.delete size={16} />
        Delete
      </DropdownMenuItem>
    </>
  );

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6 animate-fade-in">
      <PageHeader
        icon={PlaceIcon.webhooks}
        title="Webhooks"
        description="Get an HTTP callback, signed with a shared secret, whenever files, buckets or shares change."
        meta={
          !isLoading && webhooks.length > 0 ? (
            <span className="font-mono text-xs text-muted-foreground">{webhooks.length}</span>
          ) : null
        }
        primary={!isLoading && !loadError && webhooks.length === 0 ? undefined : addButton}
        overflow={
          <DropdownMenuItem onSelect={() => void fetchWebhooks()}>
            <ActionIcon.refresh size={16} />
            Refresh
          </DropdownMenuItem>
        }
      />

      {loadError && <InlineError message="Couldn't load webhooks." onRetry={() => void fetchWebhooks()} />}

      {!isLoading && !loadError && webhooks.length === 0 ? (
        <EmptyPanel
          icon={PlaceIcon.webhooks}
          title="No webhooks yet"
          body="Add an endpoint to be notified when objects, buckets or share links are created or deleted."
          action={addButton}
        />
      ) : (
        !loadError && (
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead className="hidden md:table-cell">Endpoint</TableHead>
                  <TableHead className="hidden lg:table-cell">Events</TableHead>
                  <TableHead className="hidden sm:table-cell">Last delivery</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <SkeletonRows columns={6} />
                ) : (
                  webhooks.map((wh) => {
                    const events = parseEventTypes(wh.eventTypes);
                    return (
                      <TableRow
                        key={wh.id}
                        tabIndex={0}
                        className={CLICKABLE_ROW_CLASS}
                        onClick={() => setSelectedId(wh.id)}
                        onKeyDown={rowKeyHandler(
                          () => setSelectedId(wh.id),
                          () => setToDelete(wh),
                        )}
                        aria-label={`Webhook ${wh.name}`}
                      >
                        <TableCell className="font-medium">
                          <span className="flex items-center gap-1.5">
                            <span className="max-w-[12rem] truncate" title={wh.name}>
                              {wh.name}
                            </span>
                            {wh.lastError && (
                              <StatusIcon.error
                                size={14}
                                className="shrink-0 text-warning"
                                aria-label="Last delivery failed"
                              />
                            )}
                          </span>
                        </TableCell>
                        <TableCell className="hidden max-w-0 md:table-cell md:w-full">
                          <span
                            className="block truncate font-mono text-xs text-muted-foreground"
                            title={wh.targetUrl}
                          >
                            {wh.targetUrl}
                          </span>
                        </TableCell>
                        <TableCell className="hidden lg:table-cell">
                          <span className="flex items-center gap-1">
                            {events.slice(0, 2).map((evt) => (
                              <Badge key={evt} variant="outline">
                                {shortEvent(evt)}
                              </Badge>
                            ))}
                            {events.length > 2 && (
                              <span className="font-mono text-xs text-muted-foreground">+{events.length - 2}</span>
                            )}
                          </span>
                        </TableCell>
                        <TableCell
                          className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground sm:table-cell"
                          title={wh.lastDeliveryAt ? formatDateTime(wh.lastDeliveryAt) : undefined}
                        >
                          {wh.lastDeliveryAt ? formatRelative(wh.lastDeliveryAt) : "Never"}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={wh.enabled ? "active" : "disabled"} />
                        </TableCell>
                        <TableCell>
                          <div className={ROW_ACTIONS_CLASS}>
                            <IconAction
                              label="Copy endpoint URL"
                              icon={ActionIcon.copy}
                              onClick={() => void copyUrl(wh)}
                            />
                            <OverflowMenu label={`More actions for ${wh.name}`} size="icon-sm">
                              {menuItems(wh)}
                            </OverflowMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        )
      )}

      {/* Detail panel */}
      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelectedId(null)}>
        <SheetContent side="right" className={cn(SHEET_CLASS, "sm:max-w-lg")}>
          {selected && (
            <>
              <SheetHeader className="space-y-1 border-b border-border p-5 pr-12 text-left">
                <div className="flex items-center gap-2">
                  <SheetTitle className="truncate" title={selected.name}>
                    {selected.name}
                  </SheetTitle>
                  <StatusBadge status={selected.enabled ? "active" : "disabled"} />
                </div>
                <SheetDescription>Webhook endpoint</SheetDescription>
                <div className="flex items-center gap-2 pt-2">
                  <AnimateIcon animateOnHover asChild>
                    <Button variant="outline" size="sm" onClick={() => void sendTest(selected)}>
                      <ActionIcon.sendTest size={14} />
                      Send test event
                    </Button>
                  </AnimateIcon>
                  <OverflowMenu label={`More actions for ${selected.name}`} size="icon-sm" align="start">
                    {menuItems(selected, true)}
                  </OverflowMenu>
                </div>
              </SheetHeader>

              <div className="flex-1 space-y-6 p-5">
                <section>
                  <SectionLabel>Endpoint URL</SectionLabel>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-md border border-border bg-sunken px-3 py-2 font-mono text-[13px]">
                      {selected.targetUrl}
                    </code>
                    <CopyConfirmButton value={selected.targetUrl} label="Copy endpoint URL" iconOnly size="icon" />
                  </div>
                </section>

                <section>
                  <SectionLabel>Events</SectionLabel>
                  <div className="flex flex-wrap gap-1">
                    {parseEventTypes(selected.eventTypes).map((evt) => (
                      <Badge key={evt} variant="outline" title={evt}>
                        {shortEvent(evt)}
                      </Badge>
                    ))}
                  </div>
                </section>

                <section>
                  <SectionLabel>Details</SectionLabel>
                  <DetailList>
                    <DetailRow label="Enabled">
                      <Switch
                        checked={selected.enabled}
                        onCheckedChange={() => void toggleEnabled(selected)}
                        aria-label={selected.enabled ? "Disable webhook" : "Enable webhook"}
                      />
                    </DetailRow>
                    <DetailRow label="Signing secret">
                      <span className="flex items-center justify-end gap-2">
                        <span className="font-mono text-[13px] text-muted-foreground" aria-label="Hidden">
                          ••••••••••••
                        </span>
                        <Button variant="ghost" size="sm" onClick={() => setToRotate(selected)}>
                          <ActionIcon.rotateKey size={14} />
                          Rotate
                        </Button>
                      </span>
                    </DetailRow>
                    <DetailRow label="Bucket scope" mono={!!selected.bucketScope}>
                      {selected.bucketScope || <span className="text-muted-foreground">All buckets</span>}
                    </DetailRow>
                    <DetailRow label="Created" mono>
                      {formatDateTime(selected.createdAt)}
                    </DetailRow>
                    <DetailRow label="Last delivery" mono>
                      {selected.lastDeliveryAt ? formatDateTime(selected.lastDeliveryAt) : "Never"}
                    </DetailRow>
                  </DetailList>
                </section>

                {selected.lastError && (
                  <section
                    role="alert"
                    className="rounded-md border border-destructive/25 bg-destructive/10 p-3 text-sm"
                  >
                    <p className="flex items-center gap-2 font-medium text-destructive">
                      <StatusIcon.error size={14} />
                      Last error
                    </p>
                    <p className="mt-1 break-words font-mono text-xs text-foreground">{selected.lastError}</p>
                  </section>
                )}

                <section>
                  <SectionLabel
                    action={
                      <IconAction
                        label="Refresh deliveries"
                        icon={ActionIcon.refresh}
                        onClick={() => void fetchDeliveries(selected.id)}
                      />
                    }
                  >
                    Recent deliveries
                  </SectionLabel>
                  {deliveriesLoading ? (
                    <div className="space-y-2">
                      {[0, 1, 2].map((i) => (
                        <Skeleton key={i} className="h-8 w-full" />
                      ))}
                    </div>
                  ) : deliveries.length === 0 ? (
                    <p className="rounded-md border border-dashed border-border-strong px-3 py-6 text-center text-sm text-muted-foreground">
                      No deliveries yet. Send a test event to check the endpoint.
                    </p>
                  ) : (
                    <div className="overflow-hidden rounded-md border border-border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Status</TableHead>
                            <TableHead>HTTP</TableHead>
                            <TableHead className="text-right">Tries</TableHead>
                            <TableHead className="text-right">Time</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {deliveries.slice(0, 20).map((d) => (
                            <TableRow key={d.id} title={d.lastError || d.eventId}>
                              <TableCell>
                                <DeliveryBadge status={d.status} />
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {d.lastHttpStatus ?? "—"}
                                {d.lastDurationMs ? (
                                  <span className="text-muted-foreground"> · {d.lastDurationMs}ms</span>
                                ) : null}
                              </TableCell>
                              <TableCell className="text-right font-mono text-xs">{d.attemptCount}</TableCell>
                              <TableCell
                                className="whitespace-nowrap text-right font-mono text-xs text-muted-foreground"
                                title={formatDateTime(d.createdAt)}
                              >
                                {formatRelative(d.createdAt)}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>
              </div>

              <div className="border-t border-border p-5">
                <AnimateIcon animateOnHover asChild>
                  <Button
                    variant="outline"
                    className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => setToDelete(selected)}
                  >
                    <ActionIcon.delete size={16} />
                    Delete webhook
                  </Button>
                </AnimateIcon>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <CreateWebhookDialog open={createOpen} onOpenChange={setCreateOpen} onSuccess={() => void fetchWebhooks()} />

      {/* Delete confirmation */}
      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete webhook?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-medium text-foreground">{toDelete?.name}</span> and its delivery history will be
              removed. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => void remove()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rotate confirmation */}
      <AlertDialog open={!!toRotate} onOpenChange={(o) => !o && setToRotate(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate signing secret?</AlertDialogTitle>
            <AlertDialogDescription>
              The current secret for <span className="font-medium text-foreground">{toRotate?.name}</span> stops
              working immediately. Deliveries will fail signature checks until your handler uses the new one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void rotateSecret()}>Rotate secret</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* New secret, shown once */}
      <Dialog open={!!rotatedSecret} onOpenChange={(o) => !o && setRotatedSecret(null)}>
        <DialogContent
          className="sm:max-w-lg"
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>New signing secret</DialogTitle>
            <DialogDescription>Update your webhook handler with this secret.</DialogDescription>
          </DialogHeader>
          <WarningCallout title="This secret is shown only once">
            Copy it now. If you lose it, rotate again to get a new one.
          </WarningCallout>
          {rotatedSecret && (
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-sunken px-3 py-2 font-mono text-[13px]">
                {rotatedSecret}
              </code>
              <CopyConfirmButton value={rotatedSecret} label="Copy secret" iconOnly size="icon" />
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setRotatedSecret(null)}>I've saved the secret</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
