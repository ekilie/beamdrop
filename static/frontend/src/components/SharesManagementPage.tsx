import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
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
import { buttonVariants } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { copyText } from "@/lib/clipboard";
import { Page } from "@/components/layout/Page";
import { Folder } from "lucide-react";
import { getFileIcon } from "@/lib/utils";
import { ActionIcon, PlaceIcon } from "@/components/icons/actions";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { ShowQr } from "@/components/watermelon/show-qr";
import { ShareLinkDialog } from "./ShareLinkDialog";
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
  QrCodeBlock,
  ROW_ACTIONS_CLASS,
  SHEET_CLASS,
  SectionLabel,
  SkeletonRows,
  StatusBadge,
  expiryStatus,
  formatDate,
  formatDateTime,
  formatRelative,
  openExternal,
  rowKeyHandler,
} from "@/components/management/ManagementKit";

interface ShareableLink {
  id: number;
  path: string;
  token: string;
  hasPassword: boolean;
  expiresAt?: string;
  accessCount: number;
  createdAt: string;
  isDir?: boolean;
}

const shareUrl = (token: string) => `${window.location.origin}/share/${encodeURIComponent(token)}`;
const downloadUrl = (token: string) =>
  `${window.location.origin}/api/shares/download/${encodeURIComponent(token)}`;
const baseName = (path: string) => path.split("/").filter(Boolean).pop() || path;

export function SharesManagementPage() {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [qrFor, setQrFor] = useState<ShareableLink | null>(null);
  const [toRevoke, setToRevoke] = useState<ShareableLink | null>(null);

  const linksQuery = useQuery({
    queryKey: queryKeys.shares.all,
    queryFn: async ({ signal }) => {
      const data = await api<unknown>("/api/shares/list", { signal });
      return Array.isArray(data) ? (data as ShareableLink[]) : [];
    },
    meta: { errorTitle: "Couldn't refresh share links" },
  });
  const links = linksQuery.data ?? [];
  const isLoading = linksQuery.isPending && !linksQuery.isError;
  // Only a failed first load replaces the table; a failed background refresh
  // keeps the last list on screen and toasts (see queryClient meta).
  const loadError = linksQuery.isError && linksQuery.data === undefined;
  const selected = links.find((l) => l.id === selectedId) ?? null;
  const setSelected = (link: ShareableLink | null) => setSelectedId(link?.id ?? null);

  const copyLink = async (link: ShareableLink, kind: "share" | "download" = "share") => {
    try {
      await copyText(kind === "share" ? shareUrl(link.token) : downloadUrl(link.token));
      notify.success(kind === "share" ? "Share link copied" : "Download link copied", {
        description: baseName(link.path),
      });
    } catch {
      notify.error(
        kind === "share"
          ? `Couldn't copy the link to ${baseName(link.path)}`
          : `Couldn't copy the download link to ${baseName(link.path)}`,
        undefined,
        { description: "The browser blocked clipboard access. Open the details and copy the link from there." },
      );
    }
  };

  const revokeMutation = useMutation({
    mutationFn: (link: ShareableLink) =>
      api(`/api/shares/delete?token=${encodeURIComponent(link.token)}`, { method: "DELETE" }),
    onSuccess: (_data, link) => {
      notify.success(`Link to ${baseName(link.path)} revoked`);
      queryClient.setQueryData<ShareableLink[]>(queryKeys.shares.all, (prev) =>
        prev?.filter((l) => l.id !== link.id),
      );
      setSelectedId((id) => (id === link.id ? null : id));
    },
    onError: (err, link) => {
      notify.error(`Couldn't revoke the link to ${baseName(link.path)}`, err, {
        retry: () => revokeMutation.mutate(link),
      });
    },
    // A 404 means it was already gone; either way the list should match the server.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.shares.all }),
  });

  const revoke = () => {
    if (toRevoke) revokeMutation.mutate(toRevoke);
    setToRevoke(null);
  };

  const rowMenu = (link: ShareableLink) => (
    <>
      <DropdownMenuItem onSelect={() => setSelected(link)}>
        <ActionIcon.details size={16} />
        Open details
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void copyLink(link)}>
        <ActionIcon.copyLink size={16} />
        Copy link
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void copyLink(link, "download")}>
        <ActionIcon.download size={16} />
        Copy download link
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => setQrFor(link)}>
        <ActionIcon.preview size={16} />
        Show QR code
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => openExternal(shareUrl(link.token))}>
        <ActionIcon.openExternal size={16} />
        Open link
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={DESTRUCTIVE_ITEM_CLASS} onSelect={() => setToRevoke(link)}>
        <ActionIcon.delete size={16} />
        Revoke
      </DropdownMenuItem>
    </>
  );

  const newLinkButton = (
    <AnimateIcon animateOnHover asChild>
      <Button onClick={() => setCreateOpen(true)}>
        <ActionIcon.create size={16} />
        New share link
      </Button>
    </AnimateIcon>
  );

  return (
    <Page>
      <PageHeader
        title="Shared links"
        description="Links you've handed out to files and folders. Revoke any of them at any time."
        meta={
          !isLoading && links.length > 0 ? (
            <span className="font-mono text-xs text-muted-foreground">{links.length}</span>
          ) : null
        }
        primary={!isLoading && !loadError && links.length === 0 ? undefined : newLinkButton}
        overflow={
          <DropdownMenuItem onSelect={() => void linksQuery.refetch()}>
            <ActionIcon.refresh size={16} />
            Refresh
          </DropdownMenuItem>
        }
      />

      {loadError && (
        <InlineError
          message="Couldn't load share links."
          description={describeError(linksQuery.error)}
          onRetry={() => void linksQuery.refetch()}
          retrying={linksQuery.isFetching}
        />
      )}

      {!isLoading && !loadError && links.length === 0 ? (
        <EmptyPanel
          icon={PlaceIcon.shares}
          title="No share links yet"
          body="Create a link to send a file or folder to anyone, with an optional password and expiry."
          action={newLinkButton}
        />
      ) : (
        !loadError && (
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Target</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Opens</TableHead>
                  <TableHead className="hidden sm:table-cell">Expires</TableHead>
                  <TableHead className="hidden lg:table-cell">Created</TableHead>
                  <TableHead className="w-24">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <SkeletonRows columns={6} />
                ) : (
                  links.map((link) => {
                    return (
                      <TableRow
                        key={link.id}
                        tabIndex={0}
                        className={CLICKABLE_ROW_CLASS}
                        onClick={() => setSelected(link)}
                        onKeyDown={rowKeyHandler(
                          () => setSelected(link),
                          () => setToRevoke(link),
                        )}
                        aria-label={`Share link for ${link.path}`}
                      >
                        <TableCell className="max-w-0 w-full">
                          <div className="flex min-w-0 items-center gap-2">
                            {link.isDir ? (
                              <Folder className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                            ) : (
                              <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                                {getFileIcon(baseName(link.path), "size-4 text-current")}
                              </span>
                            )}
                            <span className="truncate font-medium" title={link.path}>
                              {baseName(link.path)}
                            </span>
                            {link.hasPassword && (
                              <ActionIcon.protect
                                size={14}
                                className="shrink-0 text-muted-foreground"
                                aria-label="Password protected"
                              />
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={expiryStatus(link.expiresAt)} />
                        </TableCell>
                        <TableCell className="hidden text-right font-mono text-xs md:table-cell">
                          {link.accessCount}
                        </TableCell>
                        <TableCell
                          className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground sm:table-cell"
                          title={link.expiresAt ? formatDateTime(link.expiresAt) : undefined}
                        >
                          {link.expiresAt ? formatRelative(link.expiresAt) : "Never"}
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground lg:table-cell">
                          {formatDate(link.createdAt)}
                        </TableCell>
                        <TableCell>
                          <div className={ROW_ACTIONS_CLASS}>
                            <IconAction
                              label="Copy link"
                              icon={ActionIcon.copyLink}
                              onClick={() => void copyLink(link)}
                            />
                            <OverflowMenu label={`More actions for ${baseName(link.path)}`} size="icon-sm">
                              {rowMenu(link)}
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
      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent side="right" className={SHEET_CLASS}>
          {selected && (
            <>
              <SheetHeader className="space-y-1 border-b border-border p-5 pr-12 text-left">
                <SheetTitle className="truncate" title={selected.path}>
                  {baseName(selected.path)}
                </SheetTitle>
                <SheetDescription className="truncate font-mono text-xs" title={selected.path}>
                  {selected.path}
                </SheetDescription>
              </SheetHeader>

              <div className="flex-1 space-y-6 p-5">
                <section>
                  <SectionLabel>Share link</SectionLabel>
                  <div className="flex gap-2">
                    <Input
                      readOnly
                      value={shareUrl(selected.token)}
                      aria-label="Share link"
                      onFocus={(e) => e.currentTarget.select()}
                      className="font-mono text-xs"
                    />
                    <CopyConfirmButton value={shareUrl(selected.token)} label="Copy link" iconOnly size="icon" />
                    <AnimateIcon animateOnHover asChild>
                      <Button
                        variant="outline"
                        size="icon"
                        aria-label="Open link"
                        title="Open link"
                        onClick={() => openExternal(shareUrl(selected.token))}
                      >
                        <ActionIcon.openExternal size={16} />
                      </Button>
                    </AnimateIcon>
                  </div>
                  <div className="mt-3">
                    <ShowQr value={shareUrl(selected.token)} />
                  </div>
                </section>

                <section>
                  <SectionLabel>Direct download</SectionLabel>
                  <div className="flex gap-2">
                    <Input
                      readOnly
                      value={downloadUrl(selected.token)}
                      aria-label="Direct download link"
                      onFocus={(e) => e.currentTarget.select()}
                      className="font-mono text-xs"
                    />
                    <CopyConfirmButton
                      value={downloadUrl(selected.token)}
                      label="Copy download link"
                      iconOnly
                      size="icon"
                    />
                  </div>
                </section>

                <section>
                  <SectionLabel>Details</SectionLabel>
                  <DetailList>
                    <DetailRow label="Status">
                      <StatusBadge status={expiryStatus(selected.expiresAt)} />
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
                    <DetailRow label="Password">
                      {selected.hasPassword ? (
                        <Badge variant="info">
                          <ActionIcon.protect size={12} />
                          Required
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">None</span>
                      )}
                    </DetailRow>
                    <DetailRow label="Opens" mono>
                      {selected.accessCount}
                    </DetailRow>
                    <DetailRow label="Created" mono>
                      {formatDateTime(selected.createdAt)}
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
                    Revoke link
                  </Button>
                </AnimateIcon>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* QR quick view */}
      <Dialog open={!!qrFor} onOpenChange={(o) => !o && setQrFor(null)}>
        <DialogContent className="sm:max-w-xs">
          {qrFor && (
            <>
              <DialogHeader>
                <DialogTitle>QR code</DialogTitle>
                <DialogDescription className="truncate" title={qrFor.path}>
                  {baseName(qrFor.path)}
                </DialogDescription>
              </DialogHeader>
              <div className="grid place-items-center gap-3">
                <QrCodeBlock value={shareUrl(qrFor.token)} />
                <CopyConfirmButton value={shareUrl(qrFor.token)} label="Copy link" className="w-full" />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ShareLinkDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        fileName=""
        currentPath="."
      />

      <AlertDialog open={!!toRevoke} onOpenChange={(o) => !o && setToRevoke(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke share link?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone with the link to{" "}
              <span className="font-mono text-foreground">{toRevoke?.path}</span> will lose access immediately.
              This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={revoke}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
