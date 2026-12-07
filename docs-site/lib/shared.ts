import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'Beamdrop';
// Docs are served from the root of docs.beamdrop.cloud.
export const docsRoute = '/';
export const docsImageRoute = '/og/docs';
export const siteUrl = 'https://docs.beamdrop.cloud';
export const siteName = `${appName} Docs`;
export const siteDescription =
  'Documentation for Beamdrop, a self-hosted file server with a web UI, an S3-style REST API and an MCP server.';

/** An absolute URL on the docs site, for feeds, sitemaps and structured data. */
export function absoluteUrl(path: string) {
  return new URL(path, siteUrl).toString();
}

/** The Markdown copy of a page, served by `app/llms.mdx`. */
export function getPageMarkdownUrl(page: { url: string }) {
  return `/llms.mdx${page.url === '/' ? '/index' : page.url}.md`;
}

export const gitConfig = {
  user: 'ekilie',
  repo: 'beamdrop',
  branch: 'main',
  contentDir: 'docs-site/content/docs',
};

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'image.png'];

  return { segments, url: getImageUrl(segments, page.locale) };
}
