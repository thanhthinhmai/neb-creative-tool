// Checks the in-app Guide (docs/guide, lib/guide.ts): every article has a
// title and a one-line summary, every link to another article resolves, every
// app page it links to (`/accounts`) exists, and the menu opens it.
//   node scripts/check-guide.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const dir = path.join(root, 'docs', 'guide');
const problems = [];
const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
const slugs = new Set(files.map((f) => f.slice(0, -3)));

if (files.length === 0) problems.push('docs/guide has no articles');
const numbers = new Set();
for (const f of files) {
  if (!/^\d\d-[a-z0-9-]+\.md$/.test(f)) problems.push(`${f}: name must be NN-lower-case-words.md`);
  const n = f.slice(0, 2);
  if (numbers.has(n)) problems.push(`${f}: number ${n} used twice`);
  numbers.add(n);

  const text = readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (!/^#\s+\S/.test(lines[first] ?? '')) problems.push(`${f}: must start with a "# Title" line`);
  const summary = lines.slice(first + 1).find((l) => l.trim());
  if (!summary || /^(#|\||-|\*|\d+[.)]|```|>)/.test(summary.trim())) problems.push(`${f}: the line after the title must be a one-line summary paragraph`);

  // Links outside code blocks.
  const prose = text.replace(/```[\s\S]*?```/g, '');
  for (const [, label, href] of prose.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const article = href.match(/^(?:\.\/)?(\d\d-[a-z0-9-]+)\.md(#[\w-]*)?$/);
    if (article) {
      if (!slugs.has(article[1])) problems.push(`${f}: link "${label}" → ${href}: no such article`);
    } else if (href.startsWith('/')) {
      const page = href.split(/[?#]/)[0].replace(/\/$/, '');
      const d = path.join(root, 'app', ...page.split('/').filter(Boolean));
      if (!['page.tsx', 'route.ts'].some((p) => existsSync(path.join(d, p)))) problems.push(`${f}: link "${label}" → ${href}: no such page in app/`);
    } else if (!/^https?:\/\//.test(href)) problems.push(`${f}: link "${label}" → ${href}: use NN-slug.md, /app-path or https://`);
  }
}

if (!readFileSync(path.join(root, 'components', 'Sidebar.tsx'), 'utf8').includes("href: '/guide'")) problems.push('Sidebar.tsx: no Guide menu item');
if (!readFileSync(path.join(root, 'desktop', 'electron-builder.yml'), 'utf8').includes('docs/guide/**')) problems.push('electron-builder.yml: docs/guide is not shipped');

console.log(`${files.length} guide articles.`);
if (problems.length) {
  console.log(problems.join('\n'));
  process.exit(1);
}
console.log('OK');
