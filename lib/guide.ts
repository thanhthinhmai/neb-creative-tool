import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The Guide: how to use the app, for people and agents alike. Each article is
 * a Vietnamese Markdown file in docs/guide/NN-<slug>.md, ordered by its number.
 * The first `# ` line is the title, the first paragraph after it the summary.
 * Links between articles are plain relative links (`[…](04-video-ads.md)`), so
 * they work when the folder is read as files; the page turns them into
 * /guide/<slug> links (guideHref).
 *
 * Read from disk on each request: editing an article shows on the next reload.
 * The desktop app ships the folder (desktop/electron-builder.yml).
 */

export const GUIDE_DIR = path.join(process.cwd(), 'docs', 'guide');

/** An article's name: two digits, a dash, lower-case words. Nothing else is read. */
const SLUG = /^\d\d-[a-z0-9-]+$/;

export interface GuideArticle {
  slug: string;
  title: string;
  summary: string;
}

export function parseArticle(slug: string, text: string): GuideArticle & { markdown: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const h1 = lines.findIndex((l) => /^#\s+/.test(l));
  const title = h1 >= 0 ? lines[h1].replace(/^#\s+/, '').trim() : slug;
  // The summary: the first run of plain lines after the title.
  const rest = lines.slice(h1 + 1);
  const start = rest.findIndex((l) => l.trim() !== '');
  const para: string[] = [];
  for (let i = Math.max(start, 0); i < rest.length && rest[i].trim() && !/^(#|\||-|\*|\d+[.)]|```|>)/.test(rest[i].trim()); i++) para.push(rest[i].trim());
  // The page shows the title itself: the body starts after it.
  const markdown = rest.join('\n').trim();
  return { slug, title, summary: para.join(' '), markdown };
}

export async function listGuide(): Promise<GuideArticle[]> {
  const files = (await readdir(GUIDE_DIR).catch(() => [] as string[])).filter((f) => f.endsWith('.md') && SLUG.test(f.slice(0, -3))).sort();
  return Promise.all(
    files.map(async (f) => {
      const { slug, title, summary } = parseArticle(f.slice(0, -3), await readFile(path.join(GUIDE_DIR, f), 'utf8'));
      return { slug, title, summary };
    }),
  );
}

/** One article, or null for a name that is not an article (a bad or unknown slug). */
export async function readGuide(slug: string): Promise<(GuideArticle & { markdown: string }) | null> {
  if (!SLUG.test(slug)) return null;
  const text = await readFile(path.join(GUIDE_DIR, `${slug}.md`), 'utf8').catch(() => null);
  return text === null ? null : parseArticle(slug, text);
}

/**
 * Where a link in an article goes, in the app: another article (`05-x.md`,
 * `05-x.md#part`) → /guide/05-x; an app page (`/accounts`) stays as it is;
 * a web address opens as it is. Anything else is shown as text (null).
 */
export function guideHref(href: string): string | null {
  const article = href.match(/^(?:\.\/)?(\d\d-[a-z0-9-]+)\.md(#[\w-]*)?$/);
  if (article) return `/guide/${article[1]}${article[2] ?? ''}`;
  if (/^\/[a-z0-9/_-]*$/i.test(href)) return href;
  if (/^https?:\/\//.test(href)) return href;
  return null;
}
