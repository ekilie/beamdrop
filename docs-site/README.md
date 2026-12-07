# Beamdrop docs site

The documentation site for Beamdrop, published at https://docs.beamdrop.cloud.

It is a [Fumadocs](https://fumadocs.dev) app (Next.js App Router, `fumadocs-ui`,
`fumadocs-core`, `fumadocs-mdx`) built as a fully static export. It does not depend on the Go
server or on `static/frontend`; it lives in this folder on its own.

## Layout

| Path                                | What it is                                                               |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `content/docs/`                     | The pages, as MDX. Each folder has a `meta.json` that sets sidebar order. |
| `app/(docs)/`                       | The docs layout and the catch-all page route. Docs are served from `/`.  |
| `app/api/search/route.ts`           | Builds the static Orama search index (`/api/search`) at build time.      |
| `app/llms.txt`, `app/llms-full.txt` | Plain-text indexes of the docs for LLM tools.                            |
| `app/llms.mdx/`                     | Markdown copy of each page (used by the "Copy Markdown" button).         |
| `app/og/`                           | Open Graph images, rendered at build time.                               |
| `lib/source.ts`                     | Content source (`fumadocs-mdx` macro collection) and loader.             |
| `lib/shared.ts`                     | Site name, docs route, site URL and GitHub repository settings.          |
| `app/global.css`                    | Fumadocs preset plus the Beamdrop accent colour.                         |

MDX pages can use `Callout`, `Cards`/`Card`, `Tabs`/`Tab`, `Steps`/`Step`,
`Files`/`Folder`/`File`, `TypeTable` and `Accordions`/`Accordion` without importing them
(they are registered in `components/mdx.tsx`). Code blocks with a `tab="..."` meta are grouped
into tabs automatically.

## Develop

Requires Node.js 20+ and either bun or npm.

```bash
cd docs-site
bun install        # or: npm install
bun run dev        # or: npm run dev
```

Open http://localhost:3000.

## Build

```bash
bun run build      # or: npm run build
```

`next.config.mjs` sets `output: 'export'`, so the build writes a self-contained static site to
`out/`. Preview it locally with:

```bash
bun run start      # serves out/ with `serve`
```

Type-check and lint:

```bash
bun run types:check
bun run lint
```

## Deploy to docs.beamdrop.cloud

`out/` is plain HTML, CSS, JS and JSON, so any static host works (Cloudflare Pages, Netlify,
Vercel, GitHub Pages, S3 + CloudFront, or Caddy/nginx on a VPS). The site assumes it is served
from the root of its own domain; no `basePath` is set.

Settings for a typical static host:

- Root directory: `docs-site`
- Build command: `bun install && bun run build` (or `npm ci && npm run build`)
- Output directory: `out`

DNS: add a `CNAME` record for `docs` in the `beamdrop.cloud` zone that points to the host's
target (for example `<project>.pages.dev`, `<site>.netlify.app` or `<user>.github.io`), then add
`docs.beamdrop.cloud` as a custom domain in the host's settings so it issues a TLS certificate.
For GitHub Pages, also put a `CNAME` file containing `docs.beamdrop.cloud` in `public/` so it is
copied into `out/`.

Page URLs are exported as `<page>.html` (for example `out/api/buckets.html`). Hosts listed above
serve these at the extensionless URL (`/api/buckets`) by default. If you serve `out/` with
nginx yourself, use `try_files $uri $uri.html $uri/ =404;`; with Caddy, `try_files {path}
{path}.html` inside a `file_server` block.

If the site URL changes, update `siteUrl` in `lib/shared.ts`.
