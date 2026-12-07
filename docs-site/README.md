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
| `app/og/`, `lib/og/`                | Open Graph images (1200x630 PNG per page), rendered at build time.      |
| `app/robots.ts`, `app/sitemap.ts`   | `robots.txt` and `sitemap.xml`, with absolute URLs from `siteUrl`.       |
| `app/manifest.ts`                   | Web app manifest (name, icons).                                          |
| `lib/last-modified.ts`              | Last commit date of each page, for the sitemap and `article:modified_time`. |
| `public/`                           | Icons, favicon, and the Cloudflare Pages `_headers` file.                |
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

## SEO and link sharing

The build writes these alongside the pages:

- `robots.txt` (allows everything, points at the sitemap) and `sitemap.xml` (every page, with
  the date of the last commit that touched it).
- `og/docs/<page>/image.png`, a 1200x630 card per page with its title, description and section;
  `og/docs/image.png` is the site-wide card used for the home page. The card is drawn in
  `lib/og/image.tsx` with IBM Plex Sans (`lib/og/fonts/`, SIL OFL) and `public/icon-192x192.png`.
- On every page: a canonical URL, Open Graph and Twitter `summary_large_image` tags, a
  `text/markdown` alternate link to its Markdown copy, and JSON-LD (`TechArticle` and
  `BreadcrumbList`; `WebSite` on the home page).
- `llms.txt` (index with absolute links to each page's Markdown under `/llms.mdx/`) and
  `llms-full.txt` (every page).

## Deploy to docs.beamdrop.cloud

`.github/workflows/docs.yml` builds the site on every pull request that touches `docs-site/`
and, on pushes to `main` (or a manual run on `main`), deploys `docs-site/out` to the Cloudflare
Pages project `beamdrop-docs` with Wrangler. `public/_headers` sets security headers, long-lived
caching for `/_next/static/*`, and plain-text content types for the `llms` files.

One-time setup for a maintainer:

1. **API token.** In the Cloudflare dashboard, go to *My Profile > API Tokens > Create Token >
   Create Custom Token*, and give it the single permission *Account > Cloudflare Pages > Edit*,
   scoped to the account that owns `beamdrop.cloud`. Copy the token.
2. **Account ID.** Copy the *Account ID* from the account's *Workers & Pages* overview (right-hand
   sidebar).
3. **Repository secrets.** In GitHub, *Settings > Secrets and variables > Actions > New
   repository secret*: add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. **Pages project.** Either create it now (*Workers & Pages > Create > Pages > Direct Upload*,
   name `beamdrop-docs`, production branch `main`) or run `bunx wrangler pages project create
   beamdrop-docs --production-branch=main`. If the project doesn't exist, `wrangler pages deploy`
   asks to create it, which fails non-interactively in CI, so create it first.
5. **First deploy.** Run the *Docs* workflow from the *Actions* tab (*Run workflow* on `main`),
   or push a change under `docs-site/` to `main`. Check the site at
   `https://beamdrop-docs.pages.dev`.
6. **Free the domain.** `docs.beamdrop.cloud` is currently a custom domain of the
   `beamdrop-website` Pages project. Open *Workers & Pages > beamdrop-website > Custom domains*
   and remove `docs.beamdrop.cloud` there first; Cloudflare won't attach a hostname to two
   projects.
7. **Attach the domain.** Open *Workers & Pages > beamdrop-docs > Custom domains > Set up a
   custom domain*, enter `docs.beamdrop.cloud` and confirm. Since `beamdrop.cloud` is on
   Cloudflare, it updates the `docs` CNAME to `beamdrop-docs.pages.dev` and issues the
   certificate; wait for the status to read *Active*.
8. **Check.** `https://docs.beamdrop.cloud/robots.txt`, `/sitemap.xml`, `/llms.txt` and a page's
   `og:image` should all load. Submit `https://docs.beamdrop.cloud/sitemap.xml` in Google Search
   Console if you use it.

### Other hosts

`out/` is plain HTML, CSS, JS and JSON, so any static host works (Netlify, Vercel, GitHub Pages,
S3 + CloudFront, or Caddy/nginx on a VPS). The site assumes it is served from the root of its own
domain; no `basePath` is set. Use root directory `docs-site`, build command
`bun install && bun run build` (or `npm ci && npm run build`) and output directory `out`. The
`_headers` file is Cloudflare- and Netlify-specific; other hosts ignore it.

Page URLs are exported as `<page>.html` (for example `out/api/buckets.html`). Cloudflare Pages,
Netlify, Vercel and GitHub Pages serve these at the extensionless URL (`/api/buckets`), which
is also the canonical URL. If you serve `out/` with nginx yourself, use
`try_files $uri $uri.html $uri/ =404;`; with Caddy, `try_files {path} {path}.html` inside a
`file_server` block.

If the site URL changes, update `siteUrl` in `lib/shared.ts`; the canonical URLs, sitemap,
robots.txt, `llms.txt` links and `og:image` URLs all derive from it.
