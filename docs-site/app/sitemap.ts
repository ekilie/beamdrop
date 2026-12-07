import type { MetadataRoute } from 'next';
import { source } from '@/lib/source';
import { getLastModified } from '@/lib/last-modified';
import { absoluteUrl } from '@/lib/shared';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  return source.getPages().map((page) => ({
    url: absoluteUrl(page.url),
    lastModified: getLastModified(page.path),
    changeFrequency: 'weekly',
    // the home page, then section overviews (`/api`, `/mcp`), then everything else
    priority: page.slugs.length === 0 ? 1 : page.slugs.length === 1 ? 0.8 : 0.6,
  }));
}
