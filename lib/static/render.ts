import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { CHROME } from '../browser/chrome';
import { localPath, save } from '../storage';
import sharp from 'sharp';
import { canvasOf, composeHtml, DEFAULT_SIZES, sizeOf, type BrandKit, type CompositeSpec, type Ratio } from './compose';

/**
 * The PNG of each size, screenshotted in Chrome from the same HTML the editor
 * previews. The photos are read from disk (file URLs), so nothing depends on
 * the app's own server answering. The page shrinks words that do not fit
 * before it is shot (compose.ts FIT_SCRIPT); the shot waits for it.
 */
export async function renderComposite(
  id: string,
  spec: CompositeSpec,
  photos: string[],
  kit?: BrandKit | null,
  ratios: Ratio[] = DEFAULT_SIZES,
): Promise<Record<string, string>> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'static-render-'));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--allow-file-access-from-files'] });
  try {
    const out: Record<string, string> = {};
    for (const ratio of ratios) {
      const size = sizeOf(ratio);
      if (!size) continue;
      // Drawn on its layout canvas (1080 wide …), then scaled to the size's real pixels.
      const canvas = canvasOf(size);
      const html = composeHtml(
        spec,
        photos,
        ratio,
        (url) => {
          const file = localPath(url);
          return file ? pathToFileURL(file).href : url;
        },
        kit,
      );
      const file = path.join(dir, `${ratio.replace(/[^a-z0-9]/gi, 'x')}.html`);
      await writeFile(file, html, 'utf8');
      const page = await browser.newPage({ viewport: { width: canvas.w, height: canvas.h } });
      await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
      await page.waitForFunction(() => (window as unknown as { __fitted?: boolean }).__fitted === true, null, { timeout: 15_000 }).catch(() => {});
      const shot = await page.screenshot({ type: 'png' });
      const png = canvas.w === size.w && canvas.h === size.h ? shot : await sharp(shot).resize(size.w, size.h, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
      await page.close();
      out[ratio] = (await save({ data: png, ext: 'png', key: `static-composite|${id}|${ratio}|${Date.now()}` })).url;
    }
    return out;
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Remove a static ad's earlier exports once they are replaced (or the ad is
 * deleted). Each export is its own file (keyed on the ad and the time), so
 * nothing else points at it.
 */
export async function removeExports(urls: Iterable<string>, keep: Iterable<string> = []): Promise<void> {
  const kept = new Set(keep);
  for (const url of urls) {
    if (kept.has(url) || !/^\/generated\/[0-9a-f]+\.png$/.test(url)) continue;
    const file = localPath(url);
    if (file) await unlink(file).catch(() => {});
  }
}
