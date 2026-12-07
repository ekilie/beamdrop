import { llms, loader } from 'fumadocs-core/source';
import { absoluteUrl, docsRoute, siteDescription, siteName } from './shared';
import { defineDocs } from 'fumadocs-mdx/macro';
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema';

const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: pageSchema,
  },
  meta: {
    schema: metaSchema,
  },
});

// See https://fumadocs.dev/docs/headless/source-api for more info
export const source = loader({
  baseUrl: docsRoute,
  source: docs.toFumadocsSource(),
  plugins: [],
});

export const docsLlms = llms(source, {
  // The page tree root takes its name from the root meta.json ("Beamdrop") and has no
  // description; give the index a proper heading and summary instead.
  renderName: (item) =>
    isRoot(item) ? siteName : typeof item.name === 'string' ? item.name : '',
  renderDescription: (item) => {
    if (isRoot(item)) return siteDescription;
    return typeof item.description === 'string' ? item.description : '';
  },
  renderPage: async (page) => `# ${page.data.title} (${absoluteUrl(page.url)})

${await page.data.getText('processed')}`,
  // link to the files under `/llms.mdx`, with absolute URLs so the index works when fetched on its own
  renderUrl: (item) =>
    absoluteUrl(item.url.endsWith('.md') ? `/llms.mdx${item.url}` : item.url),
});

function isRoot(item: { type?: string }) {
  return item.type === undefined || item.type === 'root';
}
