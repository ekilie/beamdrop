import { docsLlms } from '@/lib/source';
import { absoluteUrl } from '@/lib/shared';

export const dynamic = 'force-static';
export const revalidate = false;

export async function GET() {
  const index = await (await docsLlms.serve('/llms.txt'))!.text();
  // The index starts with `# title` and `> description`; point readers at the full text after them.
  const parts = index.split('\n\n');
  parts.splice(2, 0, `Every page as Markdown in one file: ${absoluteUrl('/llms-full.txt')}`);

  return new Response(`${parts.join('\n\n').trimEnd()}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
