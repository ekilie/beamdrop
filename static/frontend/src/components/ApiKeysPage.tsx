import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api/client";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { copyText } from "@/lib/clipboard";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { CreateApiKeyDialog } from "./CreateApiKeyDialog";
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
  type Status,
  expiryStatus,
  formatDate,
  formatDateTime,
  formatRelative,
  rowKeyHandler,
} from "@/components/management/ManagementKit";

interface ApiKey {
  id: number;
  name: string;
  accessKeyId: string;
  permissions?: string;
  bucketScope?: string;
  expiresAt?: string;
  lastUsedAt?: string;
  createdAt: string;
  disabled: boolean;
}

const keyStatus = (key: ApiKey): Status => (key.disabled ? "disabled" : expiryStatus(key.expiresAt));

function formatPermissions(permissions?: string) {
  const normalized = (permissions || "").trim().toLowerCase();
  if (normalized === "read") return "Read only";
  if (normalized === "write") return "Write only";
  return "Read and write";
}

export function ApiKeysPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [toRevoke, setToRevoke] = useState<ApiKey | null>(null);

  const keysQuery = useQuery({
    queryKey: queryKeys.apiKeys.all,
    queryFn: async ({ signal }) => {
      const data = await api<{ keys?: ApiKey[] }>("/api/v1/keys", { signal });
      return data?.keys || [];
    },
    meta: { errorTitle: "Couldn't refresh API keys" },
  });
  const keys = keysQuery.data ?? [];
  const isLoading = keysQuery.isPending && !keysQuery.isError;
  // A failed background refresh keeps the last list and toasts instead.
  const loadError = keysQuery.isError && keysQuery.data === undefined;
  const selected = keys.find((k) => k.id === selectedId) ?? null;
  const setSelected = (key: ApiKey | null) => setSelectedId(key?.id ?? null);

  const copyKeyId = async (key: ApiKey) => {
    try {
      await copyText(key.accessKeyId);
      notify.success("Access key ID copied", { description: key.name });
    } catch {
      notify.error(`Couldn't copy the access key ID of “${key.name}”`, undefined, {
        description: "The browser blocked clipboard access. Open the details and copy it from there.",
      });
    }
  };

  const revokeMutation = useMutation({
    mutationFn: (key: ApiKey) =>
      api(`/api/v1/keys?accessKeyId=${encodeURIComponent(key.accessKeyId)}`, { method: "DELETE" }),
    onSuccess: (_data, key) => {
      notify.success(`API key “${key.name}” revoked`);
      queryClient.setQueryData<ApiKey[]>(queryKeys.apiKeys.all, (prev) => prev?.filter((k) => k.id !== key.id));
      setSelectedId((id) => (id === key.id ? null : id));
    },
    onError: (err, key) => {
      notify.error(`Couldn't revoke API key “${key.name}”`, err, { retry: () => revokeMutation.mutate(key) });
    },
    // A 404 means it was already revoked; refetch either way so the list matches the server.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all }),
  });

  const revoke = () => {
    if (toRevoke) revokeMutation.mutate(toRevoke);
    setToRevoke(null);
  };

  const createButton = (
    <AnimateIcon animateOnHover asChild>
      <Button onClick={() => setCreateOpen(true)}>
        <ActionIcon.create size={16} />
        Create API key
      </Button>
    </AnimateIcon>
  );

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6 animate-fade-in">
      <PageHeader
        icon={PlaceIcon.apiKeys}
        title="API keys"
        description="Credentials for the S3-compatible API. Secrets are shown once, when a key is created."
        meta={
          !isLoading && keys.length > 0 ? (
            <span className="font-mono text-xs text-muted-foreground">{keys.length}</span>
          ) : null
        }
        primary={!isLoading && !loadError && keys.length === 0 ? undefined : createButton}
        overflow={
          <>
            <DropdownMenuItem onSelect={() => void keysQuery.refetch()}>
              <ActionIcon.refresh size={16} />
              Refresh
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void navigate({ to: "/api-docs" })}>
              <PlaceIcon.apiDocs size={16} />
              API docs
            </DropdownMenuItem>
          </>
        }
      />

      {loadError && (
        <InlineError
          message="Couldn't load API keys."
          description={describeError(keysQuery.error)}
          onRetry={() => void keysQuery.refetch()}
          retrying={keysQuery.isFetching}
        />
      )}

      {!isLoading && !loadError && keys.length === 0 ? (
        <EmptyPanel
          icon={PlaceIcon.apiKeys}
          title="No API keys yet"
          body="Create a key to use Beamdrop from scripts, CI or any S3 client."
          action={createButton}
        />
      ) : (
        !loadError && (
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Access key ID</TableHead>
                  <TableHead className="hidden xl:table-cell">Scope</TableHead>
                  <TableHead className="hidden lg:table-cell">Created</TableHead>
                  <TableHead className="hidden md:table-cell">Last used</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <SkeletonRows columns={7} />
                ) : (
                  keys.map((key) => (
                    <TableRow
                      key={key.id}
                      tabIndex={0}
                      className={CLICKABLE_ROW_CLASS}
                      onClick={() => setSelected(key)}
                      onKeyDown={rowKeyHandler(
                        () => setSelected(key),
                        () => setToRevoke(key),
                      )}
                      aria-label={`API key ${key.name}`}
                    >
                      <TableCell className="font-medium">
                        <span className="block max-w-[14rem] truncate" title={key.name}>
                          {key.name}
                        </span>
                      </TableCell>
                      <TableCell>
                        <code className="block max-w-[9rem] truncate font-mono text-xs text-muted-foreground sm:max-w-none">
                          {key.accessKeyId}
                        </code>
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground xl:table-cell">
                        {formatPermissions(key.permissions)}
                        {" · "}
                        {key.bucketScope ? (
                          <span className="font-mono">{key.bucketScope}</span>
                        ) : (
                          "all buckets"
                        )}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground lg:table-cell">
                        {formatDate(key.createdAt)}
                      </TableCell>
                      <TableCell
                        className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground md:table-cell"
                        title={key.lastUsedAt ? formatDateTime(key.lastUsedAt) : undefined}
                      >
                        {key.lastUsedAt ? formatRelative(key.lastUsedAt) : "Never"}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={keyStatus(key)} />
                      </TableCell>
                      <TableCell>
                        <div className={ROW_ACTIONS_CLASS}>
                          <IconAction
                            label="Copy access key ID"
                            icon={ActionIcon.copy}
                            onClick={() => void copyKeyId(key)}
                          />
                          <OverflowMenu label={`More actions for ${key.name}`} size="icon-sm">
                            <DropdownMenuItem onSelect={() => setSelected(key)}>
                              <ActionIcon.details size={16} />
                              Open details
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void copyKeyId(key)}>
                              <ActionIcon.copy size={16} />
                              Copy access key ID
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className={DESTRUCTIVE_ITEM_CLASS} onSelect={() => setToRevoke(key)}>
                              <ActionIcon.delete size={16} />
                              Revoke
                            </DropdownMenuItem>
                          </OverflowMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        )
      )}

      {/* Detail panel */}
      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent side="right" className={SHEET_CLASS}>
          {selected && (
            <>
              <SheetHeader className="space-y-1 border-b border-border p-5 pr-12 text-left">
                <div className="flex items-center gap-2">
                  <SheetTitle className="truncate" title={selected.name}>
                    {selected.name}
                  </SheetTitle>
                  <StatusBadge status={keyStatus(selected)} />
                </div>
                <SheetDescription>S3-compatible API credential</SheetDescription>
              </SheetHeader>

              <div className="flex-1 space-y-6 p-5">
                <section>
                  <SectionLabel>Access key ID</SectionLabel>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-md border border-border bg-sunken px-3 py-2 font-mono text-xs">
                      {selected.accessKeyId}
                    </code>
                    <CopyConfirmButton value={selected.accessKeyId} label="Copy access key ID" iconOnly size="icon" />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    The secret key was shown once at creation and can't be retrieved. Create a new key if it's lost.
                  </p>
                </section>

                <section>
                  <SectionLabel>Details</SectionLabel>
                  <DetailList>
                    <DetailRow label="Permissions">
                      <Badge variant="secondary">{formatPermissions(selected.permissions)}</Badge>
                    </DetailRow>
                    <DetailRow label="Bucket scope" mono={!!selected.bucketScope}>
                      {selected.bucketScope || <span className="text-muted-foreground">All buckets</span>}
                    </DetailRow>
                    <DetailRow label="Created" mono>
                      {formatDateTime(selected.createdAt)}
                    </DetailRow>
                    <DetailRow label="Last used" mono>
                      {selected.lastUsedAt ? (
                        <>
                          {formatDateTime(selected.lastUsedAt)}
                          <span className="block text-xs text-muted-foreground">
                            {formatRelative(selected.lastUsedAt)}
                          </span>
                        </>
                      ) : (
                        "Never"
                      )}
                    </DetailRow>
                    <DetailRow label="Expires" mono>
                      {selected.expiresAt ? (
                        <>
                          {formatDateTime(selected.expiresAt)}
                          <span className="block text-xs text-muted-foreground">
                            {formatRelative(selected.expiresAt)}
                          </span>
                        </>
                      ) : (
                        "Never"
                      )}
                    </DetailRow>
                  </DetailList>
                </section>
              </div>

              <div className="border-t border-border p-5">
                <AnimateIcon animateOnHover asChild>
                  <Button
                    variant="outline"
                    className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => setToRevoke(selected)}
                  >
                    <ActionIcon.delete size={16} />
                    Revoke key
                  </Button>
                </AnimateIcon>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <CreateApiKeyDialog open={createOpen} onOpenChange={setCreateOpen} />

      <AlertDialog open={!!toRevoke} onOpenChange={(o) => !o && setToRevoke(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke API key?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-medium text-foreground">{toRevoke?.name}</span> (
              <span className="font-mono">{toRevoke?.accessKeyId}</span>) stops working immediately. Any app or
              script using it will lose access. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={revoke}>
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
