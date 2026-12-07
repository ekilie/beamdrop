import { source } from '@/lib/source';
import { notFound } from 'next/navigation';
import { getBreadcrumbItems } from 'fumadocs-core/breadcrumb';
import { renderOgImage } from '@/lib/og/image';
import { getPageImageUrl, siteDescription } from '@/lib/shared';

export const dynamic = 'force-static';
export const revalidate = false;
// only the images of existing pages, rendered at build time
export const dynamicParams = false;

export async function GET(_req: Request, { params }: RouteContext<'/og/docs/[...slug]'>) {
  const { slug } = await params;
  const page = source.getPage(slug.slice(0, -1));
  if (!page) notFound();

  // The home page doubles as the site-wide image.
  if (page.slugs.length === 0) {
    return renderOgImage({ title: 'Beamdrop documentation', description: siteDescription });
  }

  const section = getBreadcrumbItems(page.url, source.getPageTree())[0]?.name;
  return renderOgImage({
    title: page.data.title,
    description: page.data.description,
    eyebrow: typeof section === 'string' && section !== page.data.title ? section : undefined,
  });
}

export function generateStaticParams() {
  return source.getPages().map((page) => ({
    slug: getPageImageUrl(page).segments,
  }));
}
