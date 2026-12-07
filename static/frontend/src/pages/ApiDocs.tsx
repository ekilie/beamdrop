import { Page, PageHeader } from "@/components/layout/Page";
import { useEffect, useState, type ReactNode } from "react";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { ContinuousTabs } from "@/components/watermelon/continuous-tabs";
import { CopyConfirmButton } from "@/components/watermelon/copy-confirm";
import { ActionIcon, StatusIcon } from "@/components/icons/actions";
import { Button } from "@/components/ui/button";
import { docsUrl } from "@/lib/links";
import { cn } from "@/lib/utils";

interface Endpoint {
  method: string;
  path: string;
  title: string;
  description: string;
  headers?: string;
  request?: string;
  response: string;
  status: string;
}

const bucketEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/buckets",
    title: "List buckets",
    description: "Returns all buckets on the server.",
    status: "200 OK",
    response: `{
  "buckets": [
    { "name": "uploads", "createdAt": "2026-01-15T08:30:00Z" },
    { "name": "backups", "createdAt": "2026-02-01T12:00:00Z" }
  ],
  "count": 2
}`,
  },
  {
    method: "PUT",
    path: "/api/v1/buckets/{bucket}",
    title: "Create bucket",
    description:
      "Creates a new storage bucket. Bucket names must be lowercase alphanumeric with hyphens.",
    status: "201 Created",
    response: `{
  "bucket": "my-bucket",
  "created": "2026-05-14T10:00:00Z",
  "location": "/api/v1/buckets/my-bucket"
}`,
  },
  {
    method: "HEAD",
    path: "/api/v1/buckets/{bucket}",
    title: "Check bucket",
    description:
      "Check if a bucket exists. Returns 200 if it exists, 404 if not. No response body.",
    status: "200 OK / 404 Not Found",
    response: "(No body — check status code)",
  },
  {
    method: "DELETE",
    path: "/api/v1/buckets/{bucket}",
    title: "Delete bucket",
    description:
      "Deletes an empty bucket. Fails with 409 if the bucket contains objects.",
    status: "204 No Content",
    response: "(No body)",
  },
];

const objectEndpoints: Endpoint[] = [
  {
    method: "PUT",
    path: "/api/v1/buckets/{bucket}/{key}",
    title: "Upload object",
    description:
      "Upload a file. Send the raw file bytes in the request body. The key can include path separators (e.g. photos/2026/img.jpg).",
    headers: "Content-Type: application/octet-stream",
    status: "200 OK",
    response: `{
  "bucket": "my-bucket",
  "key": "photos/img.jpg",
  "etag": "d41d8cd98f00b204e9800998ecf8427e",
  "size": 102400,
  "url": "/api/v1/buckets/my-bucket/photos/img.jpg"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/buckets/{bucket}/{key}",
    title: "Download object",
    description:
      "Downloads the file. Returns the raw binary content with appropriate Content-Type and Content-Disposition headers.",
    status: "200 OK",
    response: "(Raw file bytes)",
  },
  {
    method: "HEAD",
    path: "/api/v1/buckets/{bucket}/{key}",
    title: "Object metadata",
    description:
      "Returns object metadata (size, content type, last modified) in response headers without downloading the file.",
    status: "200 OK",
    response: `(No body — metadata in headers)
Content-Type: image/jpeg
Content-Length: 102400
Last-Modified: Wed, 14 May 2026 10:00:00 GMT
ETag: "d41d8cd98f00b204e9800998ecf8427e"`,
  },
  {
    method: "GET",
    path: "/api/v1/buckets/{bucket}?prefix=...&delimiter=/",
    title: "List objects",
    description:
      "List objects in a bucket. Use prefix to filter by path and delimiter=/ to get folder-like grouping.",
    status: "200 OK",
    response: `{
  "bucket": "my-bucket",
  "prefix": "photos/",
  "delimiter": "/",
  "maxKeys": 1000,
  "isTruncated": false,
  "contents": [
    {
      "key": "photos/img.jpg",
      "size": 102400,
      "lastModified": "2026-05-14T10:00:00Z"
    }
  ],
  "commonPrefixes": ["photos/thumbnails/"]
}`,
  },
  {
    method: "DELETE",
    path: "/api/v1/buckets/{bucket}/{key}",
    title: "Delete object",
    description: "Permanently deletes an object from the bucket.",
    status: "204 No Content",
    response: "(No body)",
  },
];

const presignEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: "/api/v1/presign",
    title: "Create presigned URL",
    description:
      "Generate a short, shareable download URL with optional expiry and download limit. The returned URL does not require authentication.",
    headers: "Content-Type: application/json",
    request: `{
  "bucket": "my-bucket",
  "key": "photos/img.jpg",
  "expiresIn": "24h",
  "maxDownloads": 10
}`,
    status: "201 Created",
    response: `{
  "url": "/dl/abc123def456",
  "token": "abc123def456",
  "expiresAt": "2026-05-15T10:00:00Z",
  "maxDownloads": 10
}`,
  },
  {
    method: "GET",
    path: "/api/v1/presign",
    title: "List presigned URLs",
    description:
      "List all active presigned URLs with their download counts and expiry status.",
    status: "200 OK",
    response: `{
  "urls": [
    {
      "token": "abc123def456",
      "bucket": "my-bucket",
      "key": "photos/img.jpg",
      "downloads": 3,
      "maxDownloads": 10,
      "expiresAt": "2026-05-15T10:00:00Z",
      "createdAt": "2026-05-14T10:00:00Z"
    }
  ]
}`,
  },
  {
    method: "DELETE",
    path: "/api/v1/presign/{token}",
    title: "Revoke presigned URL",
    description:
      "Revoke a presigned URL so it can no longer be used for downloads.",
    status: "204 No Content",
    response: "(No body)",
  },
];

const keyEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: "/api/v1/keys",
    title: "Create API key",
    description:
      "Create a new API key. The secret key is returned only once so save it immediately.",
    headers: "Content-Type: application/json",
    request: `{
  "name": "my-app",
  "permissions": "readwrite",
  "bucketScope": "",
  "expiresIn": "90d"
}`,
    status: "201 Created",
    response: `{
  "accessKeyId": "BDK_a1b2c3d4e5f6g7h8",
  "secretKey": "sk_9h8g7f6e5d4c3b2a1...",
  "name": "my-app",
  "permissions": "readwrite",
  "expiresAt": "2026-08-12T10:00:00Z"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/keys",
    title: "List API keys",
    description:
      "List all API keys. Secret keys are never returned after creation.",
    status: "200 OK",
    response: `{
  "keys": [
    {
      "id": 1,
      "name": "my-app",
      "accessKeyId": "BDK_a1b2c3d4e5f6g7h8",
      "permissions": "readwrite",
      "createdAt": "2026-05-14T10:00:00Z",
      "lastUsedAt": "2026-05-14T12:30:00Z",
      "disabled": false
    }
  ]
}`,
  },
  {
    method: "DELETE",
    path: "/api/v1/keys?accessKeyId={id}",
    title: "Delete API key",
    description:
      "Permanently delete an API key. Any presigned URLs generated with this key's HMAC will stop working.",
    status: "200 OK",
    response: `{ "message": "API key deleted" }`,
  },
];

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

interface EndpointGroup {
  id: string;
  title: string;
  blurb: string;
  endpoints: Endpoint[];
}

const GROUPS: EndpointGroup[] = [
  { id: "buckets", title: "Buckets", blurb: "Top-level containers for objects.", endpoints: bucketEndpoints },
  { id: "objects", title: "Objects", blurb: "Files stored inside a bucket, addressed by key.", endpoints: objectEndpoints },
  {
    id: "presigned-urls",
    title: "Presigned URLs",
    blurb: "Short links that let anyone download one object without credentials.",
    endpoints: presignEndpoints,
  },
  { id: "api-keys", title: "API keys", blurb: "Credentials used to sign API requests.", endpoints: keyEndpoints },
];

const endpointId = (groupId: string, ep: Endpoint, i: number) =>
  `${groupId}-${ep.method.toLowerCase()}-${i}`;

const METHOD_BADGE: Record<string, BadgeProps["variant"]> = {
  GET: "success",
  PUT: "info",
  POST: "warning",
  DELETE: "destructive",
  HEAD: "outline",
};

function MethodBadge({ method }: { method: string }) {
  return (
    <Badge variant={METHOD_BADGE[method] ?? "outline"} className="w-14 shrink-0 justify-center">
      {method}
    </Badge>
  );
}

/* ------------------------------------------------------------------ */
/* Code samples                                                        */
/* ------------------------------------------------------------------ */

type Lang = "curl" | "js" | "python";

const LANGS: { id: Lang; label: string }[] = [
  { id: "curl", label: "curl" },
  { id: "js", label: "JavaScript" },
  { id: "python", label: "Python" },
];

const LANG_KEY = "beamdrop.apiDocs.lang";

const AUTH_HEADERS: [string, string][] = [
  ["Authorization", "Bearer <ACCESS_KEY_ID>:<SIGNATURE>"],
  ["X-Beamdrop-Date", "<RFC3339_TIMESTAMP>"],
];

/** Fill path placeholders with realistic sample values. */
function examplePath(path: string): string {
  return path
    .replace("{bucket}", "my-bucket")
    .replace("{key}", "photos/img.jpg")
    .replace("{token}", "abc123def456")
    .replace("{id}", "BDK_a1b2c3d4e5f6g7h8")
    .replace("prefix=...", "prefix=photos/");
}

function parseHeaders(ep: Endpoint): [string, string][] {
  const own = (ep.headers ?? "")
    .split("\n")
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => {
      const i = h.indexOf(":");
      return [h.slice(0, i).trim(), h.slice(i + 1).trim()] as [string, string];
    });
  return [...AUTH_HEADERS, ...own];
}

const isUpload = (ep: Endpoint) => ep.method === "PUT" && ep.path.includes("{key}");
const isBinaryDownload = (ep: Endpoint) => ep.method === "GET" && ep.response.startsWith("(Raw");
const hasJsonResponse = (ep: Endpoint) => ep.response.trim().startsWith("{");

function buildCurl(ep: Endpoint, baseUrl: string): string {
  const parts = [`curl -X ${ep.method} "${baseUrl}${examplePath(ep.path)}"`];
  for (const [k, v] of parseHeaders(ep)) parts.push(`  -H "${k}: ${v}"`);
  if (ep.request) parts.push(`  -d '${JSON.stringify(JSON.parse(ep.request))}'`);
  if (isUpload(ep)) parts.push(`  --data-binary @img.jpg`);
  if (isBinaryDownload(ep)) parts.push(`  -o img.jpg`);
  if (ep.method === "HEAD") parts[0] = `curl -I "${baseUrl}${examplePath(ep.path)}"`;
  return parts.join(" \\\n");
}

function buildJs(ep: Endpoint, baseUrl: string): string {
  const headers = parseHeaders(ep)
    .map(([k, v]) => `    ${/^[A-Za-z]+$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)},`)
    .join("\n");
  const lines = [
    `const res = await fetch("${baseUrl}${examplePath(ep.path)}", {`,
    `  method: "${ep.method}",`,
    `  headers: {`,
    headers,
    `  },`,
  ];
  if (ep.request) {
    const body = ep.request.split("\n").join("\n  ");
    lines.push(`  body: JSON.stringify(${body}),`);
  }
  if (isUpload(ep)) lines.push(`  body: file, // a File or Blob`);
  lines.push(`});`);
  if (hasJsonResponse(ep)) lines.push(``, `const data = await res.json();`);
  else if (isBinaryDownload(ep)) lines.push(``, `const blob = await res.blob();`);
  else lines.push(``, `console.log(res.status);`);
  return lines.join("\n");
}

function toPython(json: string): string {
  return json.replace(/\btrue\b/g, "True").replace(/\bfalse\b/g, "False").replace(/\bnull\b/g, "None");
}

function buildPython(ep: Endpoint, baseUrl: string): string {
  const headers = parseHeaders(ep)
    .filter(([k]) => !(ep.request && k === "Content-Type"))
    .map(([k, v]) => `        ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
    .join("\n");
  const lines = [
    `import requests`,
    ``,
    `res = requests.${ep.method.toLowerCase()}(`,
    `    "${baseUrl}${examplePath(ep.path)}",`,
    `    headers={`,
    headers,
    `    },`,
  ];
  if (ep.request) lines.push(`    json=${toPython(ep.request).split("\n").join("\n    ")},`);
  if (isUpload(ep)) lines.push(`    data=open("img.jpg", "rb"),`);
  lines.push(`)`);
  if (hasJsonResponse(ep)) lines.push(`print(res.json())`);
  else if (isBinaryDownload(ep)) lines.push(`open("img.jpg", "wb").write(res.content)`);
  else lines.push(`print(res.status_code)`);
  return lines.join("\n");
}

function CodeBlock({ code, label, toolbar }: { code: string; label: string; toolbar?: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-md border border-border bg-sunken">
      <div className="flex min-h-10 items-center justify-between gap-2 border-b border-border py-1 pl-1 pr-1.5">
        {toolbar ?? <span className="eyebrow px-2">{label}</span>}
        <CopyConfirmButton value={code} label={`Copy ${label.toLowerCase()}`} iconOnly variant="ghost" />
      </div>
      <pre className="scrollbar-thin overflow-x-auto p-3 font-mono text-xs leading-5 text-foreground">{code}</pre>
    </div>
  );
}

function LangTabs({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <ContinuousTabs
      aria-label="Language"
      tabs={LANGS}
      activeId={lang}
      onChange={(id) => onChange(id as Lang)}
      className="h-8 border-0 bg-transparent shadow-none [&_button]:px-2.5 [&_button]:text-xs"
    />
  );
}

/* ------------------------------------------------------------------ */
/* Layout pieces                                                       */
/* ------------------------------------------------------------------ */

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm font-semibold text-foreground">{label}</h4>
      {children}
    </div>
  );
}

function Callout({ tone, children }: { tone: "warning" | "info"; children: ReactNode }) {
  const Icon = tone === "warning" ? StatusIcon.error : StatusIcon.info;
  return (
    <div
      className={cn(
        "flex gap-2.5 rounded-md border px-3 py-2.5 text-sm",
        tone === "warning" ? "border-warning/30 bg-warning/10" : "border-info/25 bg-info/10",
      )}
    >
      <Icon size={16} className={cn("mt-0.5 shrink-0", tone === "warning" ? "text-warning" : "text-info")} />
      <div className="text-foreground">{children}</div>
    </div>
  );
}

const inlineCode = "rounded-sm bg-sunken px-1 py-px font-mono text-xs text-foreground";

function EndpointDoc({
  id,
  ep,
  baseUrl,
  lang,
  onLang,
}: {
  id: string;
  ep: Endpoint;
  baseUrl: string;
  lang: Lang;
  onLang: (l: Lang) => void;
}) {
  const sample = lang === "curl" ? buildCurl(ep, baseUrl) : lang === "js" ? buildJs(ep, baseUrl) : buildPython(ep, baseUrl);
  const responseIsNote = ep.response.startsWith("(") && !ep.response.includes("\n");

  return (
    <article id={id} className="scroll-mt-20 space-y-4 border-t border-border pt-6">
      <div className="space-y-2">
        <h3 className="font-sans text-base font-semibold">{ep.title}</h3>
        <div className="flex min-w-0 items-center gap-2">
          <MethodBadge method={ep.method} />
          <code className="truncate font-mono text-sm text-foreground" title={ep.path}>
            {ep.path}
          </code>
        </div>
        <p className="max-w-[68ch] text-sm text-muted-foreground">{ep.description}</p>
      </div>

      {ep.request && (
        <Field label="Request body">
          <CodeBlock code={ep.request} label="Request body" />
        </Field>
      )}

      <Field label="Example">
        <CodeBlock code={sample} label="Example" toolbar={<LangTabs lang={lang} onChange={onLang} />} />
      </Field>

      <Field label="Response">
        <div className="mb-2 flex items-center gap-2">
          <Badge variant={ep.status.startsWith("2") ? "success" : "outline"}>{ep.status}</Badge>
          {responseIsNote && <span className="text-sm text-muted-foreground">{ep.response.slice(1, -1)}</span>}
        </div>
        {!responseIsNote && <CodeBlock code={ep.response} label="Response" />}
      </Field>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

const GUIDE_SECTIONS = [
  { id: "quick-start", title: "Quick start" },
  { id: "authentication", title: "Authentication" },
];

function quickStart(baseUrl: string, lang: Lang): string {
  if (lang === "js")
    return `const BASE = "${baseUrl}";
const headers = {
  Authorization: "Bearer <ACCESS_KEY_ID>:<SIGNATURE>",
  "X-Beamdrop-Date": "<RFC3339_TIMESTAMP>",
};

// 1. Create a bucket
await fetch(\`\${BASE}/api/v1/buckets/my-files\`, { method: "PUT", headers });

// 2. Upload a file
await fetch(\`\${BASE}/api/v1/buckets/my-files/photo.jpg\`, { method: "PUT", headers, body: file });

// 3. List objects
const list = await (await fetch(\`\${BASE}/api/v1/buckets/my-files\`, { headers })).json();

// 4. Create a presigned download link (downloading it needs no auth)
const link = await (
  await fetch(\`\${BASE}/api/v1/presign\`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ bucket: "my-files", key: "photo.jpg", expiresIn: "24h" }),
  })
).json();`;
  if (lang === "python")
    return `import requests

BASE = "${baseUrl}"
headers = {
    "Authorization": "Bearer <ACCESS_KEY_ID>:<SIGNATURE>",
    "X-Beamdrop-Date": "<RFC3339_TIMESTAMP>",
}

# 1. Create a bucket
requests.put(f"{BASE}/api/v1/buckets/my-files", headers=headers)

# 2. Upload a file
with open("photo.jpg", "rb") as f:
    requests.put(f"{BASE}/api/v1/buckets/my-files/photo.jpg", headers=headers, data=f)

# 3. List objects
print(requests.get(f"{BASE}/api/v1/buckets/my-files", headers=headers).json())

# 4. Create a presigned download link (downloading it needs no auth)
link = requests.post(
    f"{BASE}/api/v1/presign",
    headers=headers,
    json={"bucket": "my-files", "key": "photo.jpg", "expiresIn": "24h"},
).json()`;
  return `# 1. Create a bucket
curl -X PUT "${baseUrl}/api/v1/buckets/my-files" \\
  -H "Authorization: Bearer <ACCESS_KEY_ID>:<SIGNATURE>" \\
  -H "X-Beamdrop-Date: <RFC3339_TIMESTAMP>"

# 2. Upload a file
curl -X PUT "${baseUrl}/api/v1/buckets/my-files/photo.jpg" \\
  -H "Authorization: Bearer <ACCESS_KEY_ID>:<SIGNATURE>" \\
  -H "X-Beamdrop-Date: <RFC3339_TIMESTAMP>" \\
  --data-binary @photo.jpg

# 3. List objects
curl "${baseUrl}/api/v1/buckets/my-files" \\
  -H "Authorization: Bearer <ACCESS_KEY_ID>:<SIGNATURE>" \\
  -H "X-Beamdrop-Date: <RFC3339_TIMESTAMP>"

# 4. Create a presigned download link (downloading it needs no auth)
curl -X POST "${baseUrl}/api/v1/presign" \\
  -H "Authorization: Bearer <ACCESS_KEY_ID>:<SIGNATURE>" \\
  -H "X-Beamdrop-Date: <RFC3339_TIMESTAMP>" \\
  -H "Content-Type: application/json" \\
  -d '{"bucket":"my-files","key":"photo.jpg","expiresIn":"24h"}'`;
}

function signingExample(baseUrl: string, lang: Lang): string {
  if (lang === "js")
    return `import { createHmac } from "node:crypto";

const method = "GET";
const path = "/api/v1/buckets"; // path only, no query string
const date = new Date().toISOString().replace(/\\.\\d{3}Z$/, "Z");

const signature = createHmac("sha256", SECRET_KEY)
  .update(\`\${method}\\n\${path}\\n\${date}\`)
  .digest("base64");

const res = await fetch(\`${baseUrl}\${path}\`, {
  headers: {
    Authorization: \`Bearer \${ACCESS_KEY_ID}:\${signature}\`,
    "X-Beamdrop-Date": date,
  },
});`;
  if (lang === "python")
    return `import base64, hashlib, hmac
from datetime import datetime, timezone

import requests

method = "GET"
path = "/api/v1/buckets"  # path only, no query string
date = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

message = f"{method}\\n{path}\\n{date}".encode()
signature = base64.b64encode(
    hmac.new(SECRET_KEY.encode(), message, hashlib.sha256).digest()
).decode()

res = requests.get(
    f"${baseUrl}{path}",
    headers={
        "Authorization": f"Bearer {ACCESS_KEY_ID}:{signature}",
        "X-Beamdrop-Date": date,
    },
)`;
  return `METHOD=GET
REQ_PATH=/api/v1/buckets   # path only, no query string
DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)

SIGNATURE=$(printf '%s\\n%s\\n%s' "$METHOD" "$REQ_PATH" "$DATE" \\
  | openssl dgst -sha256 -hmac "$SECRET_KEY" -binary | base64)

curl "${baseUrl}$REQ_PATH" \\
  -H "Authorization: Bearer $ACCESS_KEY_ID:$SIGNATURE" \\
  -H "X-Beamdrop-Date: $DATE"`;
}

export default function ApiDocsPage() {
  const baseUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:7777";

  // One language choice drives every sample on the page, and is remembered.
  const [lang, setLangState] = useState<Lang>(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LANG_KEY);
    } catch {
      // Storage blocked (privacy mode, sandboxed frame): fall back to curl.
    }
    return saved === "js" || saved === "python" || saved === "curl" ? saved : "curl";
  });
  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // Storage blocked or full: the choice still applies for this visit.
    }
  };

  // Highlight the section currently in view.
  const [active, setActive] = useState<string>(GUIDE_SECTIONS[0].id);
  useEffect(() => {
    const ids = [...GUIDE_SECTIONS.map((s) => s.id), ...GROUPS.flatMap((g) => [g.id, ...g.endpoints.map((ep, i) => endpointId(g.id, ep, i))])];
    const els = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
    const visible = new Map<string, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.set(e.target.id, e.boundingClientRect.top);
          else visible.delete(e.target.id);
        }
        const first = ids.find((id) => visible.has(id));
        if (first) setActive(first);
      },
      { rootMargin: "-64px 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  const navLink = (id: string, children: ReactNode, sub = false) => (
    <a
      href={`#${id}`}
      aria-current={active === id ? "location" : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-md border-l-2 py-1 pr-2 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        sub ? "pl-4" : "pl-2.5",
        active === id
          ? "border-primary bg-accent text-foreground"
          : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {children}
    </a>
  );

  return (
    <Page>
      <PageHeader
        title="API docs"
        description={
          <>
          An S3-style REST API for buckets, objects, presigned links and API keys. All endpoints are relative to{" "}
          <span className="inline-flex items-center gap-0.5 align-middle">
            <code className={inlineCode}>{baseUrl}</code>
            <CopyConfirmButton value={baseUrl} label="Copy base URL" iconOnly variant="ghost" className="size-7" />
          </span>
          </>
        }
        actions={
          <Button asChild variant="outline">
            <a href={docsUrl("/api")} target="_blank" rel="noopener noreferrer">
              Full documentation
              <ActionIcon.openExternal size={16} />
            </a>
          </Button>
        }
      />

      <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10">
        <nav aria-label="On this page" className="hidden lg:block">
          <div className="scrollbar-thin sticky top-16 max-h-[calc(100dvh-5rem)] space-y-5 overflow-y-auto pb-6">
            <div className="space-y-0.5">
              <p className="eyebrow mb-1.5 px-2.5">Guides</p>
              {GUIDE_SECTIONS.map((s) => navLink(s.id, s.title))}
            </div>
            {GROUPS.map((g) => (
              <div key={g.id} className="space-y-0.5">
                <p className="eyebrow mb-1.5 px-2.5">{g.title}</p>
                {g.endpoints.map((ep, i) =>
                  navLink(
                    endpointId(g.id, ep, i),
                    <>
                      <span className="w-10 shrink-0 font-mono text-2xs text-muted-foreground">{ep.method}</span>
                      <span className="truncate">{ep.title}</span>
                    </>,
                    true,
                  ),
                )}
              </div>
            ))}
          </div>
        </nav>

        <div className="min-w-0 space-y-12">
          <section id="quick-start" className="scroll-mt-20 space-y-3">
            <h2 className="text-xl font-semibold">Quick start</h2>
            <p className="max-w-[68ch] text-sm text-muted-foreground">
              Create a bucket, upload a file, list it, and share it. Every request is signed; see{" "}
              <a href="#authentication" className="text-primary underline-offset-4 hover:underline">
                authentication
              </a>{" "}
              for how to compute the signature.
            </p>
            <CodeBlock code={quickStart(baseUrl, lang)} label="Quick start" toolbar={<LangTabs lang={lang} onChange={setLang} />} />
          </section>

          <section id="authentication" className="scroll-mt-20 space-y-4">
            <h2 className="text-xl font-semibold">Authentication</h2>
            <p className="max-w-[68ch] text-sm text-muted-foreground">
              Every API request carries two headers, signed with an API key's secret using HMAC-SHA256.
            </p>
            <pre className="overflow-x-auto rounded-md border border-border bg-sunken p-3 font-mono text-xs leading-5 text-foreground">
              {`Authorization: Bearer <ACCESS_KEY_ID>:<SIGNATURE>\nX-Beamdrop-Date: <RFC3339_TIMESTAMP>`}
            </pre>
            <ol className="max-w-[68ch] list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground marker:font-mono marker:text-xs">
              <li>
                Build the string to sign: <code className={inlineCode}>METHOD\nPATH\nTIMESTAMP</code>, where PATH is the
                URL path without the query string.
              </li>
              <li>
                Compute HMAC-SHA256 of that string with your <span className="text-foreground">secret key</span>.
              </li>
              <li>Base64-encode the digest. That is the signature.</li>
            </ol>
            <CodeBlock code={signingExample(baseUrl, lang)} label="Signing example" toolbar={<LangTabs lang={lang} onChange={setLang} />} />
            <div className="space-y-2">
              <Callout tone="warning">
                The timestamp must be within <span className="tabular-nums">15 minutes</span> of the server's clock, in UTC
                (RFC 3339, e.g. <code className={inlineCode}>2026-05-14T10:00:00Z</code>).
              </Callout>
              <Callout tone="info">
                When the server runs with <code className={inlineCode}>-api-auth=false</code>, these headers are not
                required and all API endpoints are open.
              </Callout>
            </div>
          </section>

          {GROUPS.map((g) => (
            <section key={g.id} id={g.id} className="scroll-mt-20 space-y-6">
              <div>
                <h2 className="text-xl font-semibold">{g.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{g.blurb}</p>
              </div>
              {g.endpoints.map((ep, i) => (
                <EndpointDoc
                  key={endpointId(g.id, ep, i)}
                  id={endpointId(g.id, ep, i)}
                  ep={ep}
                  baseUrl={baseUrl}
                  lang={lang}
                  onLang={setLang}
                />
              ))}
            </section>
          ))}
        </div>
      </div>
    </Page>
  );
}
