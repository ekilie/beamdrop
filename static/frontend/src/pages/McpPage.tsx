import { Page, PageHeader } from "@/components/layout/Page";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { ActionIcon, PlaceIcon, StatusIcon } from "@/components/icons/actions";
import { docsUrl } from "@/lib/links";
import { copyText } from "@/lib/clipboard";
import { api } from "@/lib/api/client";
import { describeError, notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";

interface MCPInfo {
  protocol: string;
  transport: string;
  version: string;
  name: string;
  description: string;
  methods: string[];
}

const TOOL_GROUPS: { group: string; tools: { name: string; desc: string }[] }[] = [
  {
    group: "Buckets",
    tools: [
      { name: "list_buckets", desc: "List all storage buckets" },
      { name: "create_bucket", desc: "Create a new bucket" },
      { name: "delete_bucket", desc: "Delete an empty bucket" },
      { name: "bucket_exists", desc: "Check whether a bucket exists" },
    ],
  },
  {
    group: "Objects",
    tools: [
      { name: "list_objects", desc: "List objects, filtered by prefix and delimiter" },
      { name: "put_object", desc: "Upload content to a bucket" },
      { name: "get_object", desc: "Download an object" },
      { name: "head_object", desc: "Read an object's metadata" },
      { name: "delete_object", desc: "Delete an object" },
    ],
  },
  {
    group: "Presigned URLs",
    tools: [
      { name: "create_presigned_url", desc: "Create a shareable download URL" },
      { name: "list_presigned_urls", desc: "List all presigned URLs" },
      { name: "get_presigned_url", desc: "Read a presigned URL's details" },
      { name: "delete_presigned_url", desc: "Revoke a presigned URL" },
    ],
  },
  {
    group: "API keys",
    tools: [
      { name: "list_api_keys", desc: "List API keys (secrets are never returned)" },
      { name: "create_api_key", desc: "Create a new API key" },
      { name: "delete_api_key", desc: "Delete an API key" },
    ],
  },
];

const TOOL_COUNT = TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0);

export default function McpPage() {
  const infoQuery = useQuery({
    queryKey: queryKeys.mcp.info,
    queryFn: ({ signal }) => api<MCPInfo>("/api/mcp", { signal }),
    staleTime: 5 * 60_000,
  });
  const info = infoQuery.data ?? null;
  // A failed first load is shown inline; with info already shown, a failed
  // background refresh keeps the last known details.
  const error = infoQuery.isError && !info ? describeError(infoQuery.error) : null;

  const mcpUrl = `${window.location.origin}/api/mcp`;

  const config = JSON.stringify(
    {
      mcpServers: {
        beamdrop: {
          url: mcpUrl,
          headers: {
            Authorization: "Bearer BDK_your_key:signature",
            "X-Beamdrop-Date": "ISO-8601-timestamp",
          },
        },
      },
    },
    null,
    2,
  );

  const copyUrl = async () => {
    try {
      await copyText(mcpUrl);
      notify.info("Endpoint URL copied", { description: mcpUrl });
    } catch {
      notify.error("Couldn't copy the endpoint URL", undefined, {
        description: "Your browser blocked clipboard access. Select the URL and copy it manually.",
      });
    }
  };

  return (
    <Page width="reading">
      <PageHeader
        title="MCP server"
        meta={
          <>
            {info && (
              <Badge variant="success">
                <StatusIcon.success size={12} />
                Active
              </Badge>
            )}
            {error && (
              <Badge variant="destructive">
                <StatusIcon.error size={12} />
                Unavailable
              </Badge>
            )}
          </>
        }
        description="Lets AI agents such as Claude or Copilot manage buckets, files and share links on this server through the Model Context Protocol, authenticated with your API keys."
        actions={
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label="More actions">
                      <ActionIcon.more size={16} />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>More actions</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={copyUrl}>
                  <ActionIcon.copyLink size={16} />
                  Copy endpoint URL
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/api-docs">
                    <PlaceIcon.apiDocs size={16} />
                    API docs
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={docsUrl("/mcp")} target="_blank" rel="noopener noreferrer">
                    <ActionIcon.openExternal size={16} />
                    MCP guide
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href="/llms.txt" target="_blank" rel="noreferrer">
                    <ActionIcon.openExternal size={16} />
                    Open llms.txt
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/api-keys">
                    <PlaceIcon.apiKeys size={16} />
                    Manage API keys
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
        }
      />

      {/* Connection */}
      <section className="rounded-lg border border-border bg-card shadow-subtle">
        <div className="space-y-4 p-5">
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold">Connect a client</h2>
            <p className="max-w-[68ch] text-sm text-muted-foreground">
              Add this to <code className="rounded-sm bg-sunken px-1 py-px font-mono text-xs text-foreground">claude_desktop_config.json</code>{" "}
              or your MCP client's settings, then replace the placeholder headers with an API key and its HMAC signature.
            </p>
          </div>

          <div className="relative">
            <pre className="scrollbar-thin overflow-x-auto rounded-md border border-border bg-sunken p-4 pr-14 font-mono text-xs leading-5 text-foreground">
              {config}
            </pre>
            <CopyConfirmButton value={config} label="Copy config" iconOnly variant="ghost" className="absolute right-2 top-2" />
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border px-5 py-4 text-sm sm:grid-cols-4">
          <div className="col-span-2 min-w-0">
            <dt className="eyebrow">Endpoint</dt>
            <dd className="mt-1 flex items-center gap-1">
              <span className="truncate font-mono text-xs">{mcpUrl}</span>
              <CopyConfirmButton value={mcpUrl} label="Copy endpoint URL" iconOnly variant="ghost" />
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Protocol</dt>
            <dd className="mt-1 font-mono text-xs">
              {info ? `MCP ${info.version}` : error ? "–" : <Skeleton className="h-4 w-20" />}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Transport</dt>
            <dd className="mt-1 font-mono text-xs">
              {info ? info.transport : error ? "–" : <Skeleton className="h-4 w-20" />}
            </dd>
          </div>
        </dl>

        {error && (
          <div role="alert" className="flex items-center justify-between gap-3 border-t border-border bg-destructive/10 px-5 py-2.5 text-sm text-destructive">
            <span className="flex items-center gap-2">
              <StatusIcon.error size={16} />
              Couldn't reach the MCP endpoint. {error}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void infoQuery.refetch()} disabled={infoQuery.isFetching}>
              Try again
            </Button>
          </div>
        )}

        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
          <span className="font-mono text-foreground">POST</span> requests use the same HMAC-SHA256 API key
          authentication as the S3 API. <span className="font-mono text-foreground">GET</span> is public and only
          returns server info.
        </p>
      </section>

      {/* Tools */}
      <section className="overflow-hidden rounded-lg border border-border bg-card shadow-subtle">
        <div className="flex items-baseline justify-between gap-3 px-5 pb-2 pt-4">
          <h2 className="text-base font-semibold">Tools</h2>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{TOOL_COUNT} available</span>
        </div>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className="eyebrow h-9 w-56 px-5 text-left font-medium">Tool</th>
              <th className="eyebrow h-9 px-3 text-left font-medium">Description</th>
            </tr>
          </thead>
          <tbody>
            {TOOL_GROUPS.map((g) => (
              <ToolGroup key={g.group} {...g} />
            ))}
          </tbody>
        </table>
      </section>
    </Page>
  );
}

function ToolGroup({ group, tools }: { group: string; tools: { name: string; desc: string }[] }) {
  return (
    <>
      <tr className="border-b border-border bg-sunken/60">
        <th colSpan={2} scope="colgroup" className="eyebrow h-7 px-5 text-left font-medium">
          {group}
        </th>
      </tr>
      {tools.map((t) => (
        <tr key={t.name} className="h-10 border-b border-border last:border-0">
          <td className="whitespace-nowrap px-5 font-mono text-xs text-foreground">{t.name}</td>
          <td className="px-3 py-2 text-muted-foreground">{t.desc}</td>
        </tr>
      ))}
    </>
  );
}
