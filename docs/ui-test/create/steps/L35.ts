// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/settings?tab=proxies'); await page.waitForTimeout(2500);
  await s('B-proxies');
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').slice(0, 1500));
  log(await page.locator('main input, main textarea, main button').evaluateAll(x => x.map(e => e.tagName + ':' + (e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 50)).join('\n')));
};
