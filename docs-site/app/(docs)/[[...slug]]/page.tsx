import { source } from '@/lib/source';
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from 'fumadocs-ui/layouts/docs/page';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/components/mdx';
import type { Metadata } from 'next';
import { createRelativeLink } from 'fumadocs-ui/mdx';
import { getBreadcrumbItems } from 'fumadocs-core/breadcrumb';
import { JsonLd } from '@/components/json-ld';
import { getLastModified } from '@/lib/last-modified';
import {
  absoluteUrl,
  appName,
  getPageImageUrl,
  getPageMarkdownUrl,
  gitConfig,
  siteDescription,
  siteName,
  siteUrl,
} from '@/lib/shared';

export default async function Page(props: PageProps<'/[[...slug]]'>) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const { body: MDX, toc } = await page.data.load();
  const markdownUrl = getPageMarkdownUrl(page);

  return (
    <DocsPage toc={toc} full={page.data.full} tableOfContent={{ style: 'clerk' }}>
      <JsonLd data={getStructuredData(page)} />
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">{page.data.description}</DocsDescription>
      <div className="flex flex-row gap-2 items-center border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdownUrl} />
        <ViewOptionsPopover
          markdownUrl={markdownUrl}
          githubUrl={`https://github.com/${gitConfig.user}/${gitConfig.repo}/blob/${gitConfig.branch}/${gitConfig.contentDir}/${encodeURI(page.path)}`}
        />
      </div>
      <DocsBody>
        <MDX
          components={getMDXComponents({
            // link to other pages with relative file paths
            a: createRelativeLink(source, page),
          })}
        />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source.generateParams();
}

type DocsPageData = NonNullable<ReturnType<typeof source.getPage>>;

export async function generateMetadata(props: PageProps<'/[[...slug]]'>): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const isHome = page.slugs.length === 0;
  // The home page keeps the bare site name; other pages go through the `%s | Beamdrop Docs` template.
  const title = isHome ? siteName : page.data.title;
  const description = page.data.description ?? siteDescription;
  const image = {
    url: getPageImageUrl(page).url,
    width: 1200,
    height: 630,
    alt: isHome ? siteName : `${page.data.title} - ${siteName}`,
  };
  const modified = getLastModified(page.path);

  return {
    title: isHome ? { absolute: title } : title,
    description,
    alternates: {
      canonical: page.url,
      types: { 'text/markdown': getPageMarkdownUrl(page) },
    },
    openGraph: {
      type: isHome ? 'website' : 'article',
      url: page.url,
      siteName,
      locale: 'en_US',
      title,
      description,
      images: [image],
      ...(!isHome && modified ? { modifiedTime: modified.toISOString() } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
    },
  };
}

/** TechArticle and BreadcrumbList for a docs page, WebSite for the home page. */
function getStructuredData(page: DocsPageData) {
  const url = absoluteUrl(page.url);
  const image = absoluteUrl(getPageImageUrl(page).url);
  const publisher = {
    '@type': 'Organization',
    name: appName,
    url: 'https://beamdrop.cloud',
    logo: absoluteUrl('/icon-512x512.png'),
  };

  if (page.slugs.length === 0) {
    return {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: siteName,
      url: siteUrl,
      description: siteDescription,
      inLanguage: 'en',
      publisher,
    };
  }

  // Docs home, then the section folders that have an overview page, then the page itself.
  const crumbs = [
    { name: siteName, url: siteUrl },
    ...getBreadcrumbItems(page.url, source.getPageTree()).flatMap((item, i) => {
      // Folders list their `index` page in meta.json, so the folder item has no URL; the
      // folders mirror the URL, so the overview page is the one at this depth of the slugs.
      const url = item.url ?? source.getPage(page.slugs.slice(0, i + 1))?.url;
      if (!url || url === page.url || typeof item.name !== 'string') return [];
      return [{ name: item.name, url: absoluteUrl(url) }];
    }),
    { name: page.data.title, url },
  ];
  const modified = getLastModified(page.path);

  return [
    {
      '@context': 'https://schema.org',
      '@type': 'TechArticle',
      headline: page.data.title,
      description: page.data.description,
      url,
      mainEntityOfPage: url,
      image,
      inLanguage: 'en',
      ...(modified ? { dateModified: modified.toISOString() } : {}),
      isPartOf: { '@type': 'WebSite', name: siteName, url: siteUrl },
      author: publisher,
      publisher,
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map((crumb, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: crumb.name,
        item: crumb.url,
      })),
    },
  ];
}
