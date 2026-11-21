// Runs one UI step against a test copy of the desktop app (scripts/ui-test/launch.mjs).
//
//   npx tsx scripts/ui-test/run.mts <area> <step.ts> [--cdp 9333]
//
// <step.ts> exports `default async ({ page, shot, log }) => {}`. It drives the real
// window over CDP like a person would (click, type, upload, wait for text) — no
// API calls. The window's state stays between steps. Screenshots go to
// docs/ui-test/<area>/shots/<NNN>-<name>.png; console errors, failed requests
// (>=400) and page errors seen during the step are printed at the end.
import { mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright-core';

const args = process.argv.slice(2);
const [area, stepFile] = args.filter((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const cdpIdx = args.indexOf('--cdp');
const cdp = cdpIdx >= 0 ? Number(args[cdpIdx + 1]) : 9333;
if (!area || !stepFile) {
  console.error('usage: npx tsx scripts/ui-test/run.mts <area> <step.ts> [--cdp 9333]');
  process.exit(1);
}
const shots = path.join('docs', 'ui-test', area, 'shots');
mkdirSync(shots, { recursive: true });
let n = readdirSync(shots).filter((f) => f.endsWith('.png')).length;

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
const pages = browser.contexts().flatMap((c) => c.pages());
// The first-run setup window (area "wizard") is a file:// page.
const page = pages.find((p) => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()) || (area === 'wizard' && p.url().startsWith('file:')));
if (!page) {
  console.error('no app window; pages:', pages.map((p) => p.url()));
  process.exit(1);
}

// A minimized window does not paint, and screenshots then hang: bring it back first.
try {
  const cdpSession = await page.context().newCDPSession(page);
  const { windowId } = (await cdpSession.send('Browser.getWindowForTarget')) as { windowId: number };
  const { bounds } = (await cdpSession.send('Browser.getWindowBounds', { windowId })) as { bounds: { windowState?: string } };
  if (bounds.windowState === 'minimized') await cdpSession.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  await cdpSession.detach();
} catch {}

const problems: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 300)}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 300)}`));
page.on('response', (r) => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.request().method()} ${r.url()}`); });

const shot = async (name: string, p: Page = page) => {
  const file = path.join(shots, `${String(++n).padStart(3, '0')}-${name.replace(/[^a-z0-9-]+/gi, '-')}.png`);
  await p.screenshot({ path: file });
  console.log(`shot: ${file}`);
  return file;
};
const log = (...a: unknown[]) => console.log(...a);

let failed = false;
try {
  const mod = await import(pathToFileURL(path.resolve(stepFile)).href);
  await (mod.default as (ctx: { page: Page; shot: typeof shot; log: typeof log }) => Promise<void>)({ page, shot, log });
} catch (e) {
  failed = true;
  console.error('STEP FAILED:', e instanceof Error ? e.message : e);
  await shot('failure').catch(() => {});
}
console.log(`url: ${page.url()}`);
if (problems.length) console.log(`problems during step:\n  ${problems.join('\n  ')}`);
await browser.close().catch(() => {}); // disconnects only; the app keeps running
process.exit(failed ? 1 : 0);
