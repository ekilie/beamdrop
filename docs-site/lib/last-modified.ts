import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';

const cache = new Map<string, Date | undefined>();

/**
 * When a page's source file last changed: the date of the last commit that touched it, or the
 * file's mtime outside a git checkout. CI must check out full history (`fetch-depth: 0`),
 * otherwise every page gets the date of the newest commit.
 *
 * @param file - the page's path relative to the content directory, like `api/buckets.mdx`
 */
export function getLastModified(file: string): Date | undefined {
  if (cache.has(file)) return cache.get(file);

  const absolute = path.join(process.cwd(), 'content/docs', file);
  let date: Date | undefined;
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cI', '--', absolute], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) date = new Date(out);
  } catch {
    // not a git checkout, or git is missing
  }
  if (!date) {
    try {
      date = statSync(absolute).mtime;
    } catch {
      date = undefined;
    }
  }

  cache.set(file, date);
  return date;
}
