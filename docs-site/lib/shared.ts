import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'Beamdrop';
// Docs are served from the root of docs.beamdrop.cloud.
export const docsRoute = '/';
export const docsImageRoute = '/og/docs';
export const siteUrl = 'https://docs.beamdrop.cloud';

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
