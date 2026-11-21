// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/settings?tab=notifications'); await page.waitForTimeout(2500);
  await s('B-notif');
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').slice(250, 1500));
  log(await page.locator('main input, main textarea, main button').evaluateAll(x => x.map(e => e.tagName + ':' + (e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 60) + ':' + (e.value||'').slice(0,20)).join('\n')));
};
