// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/templates?tab=image'); await page.waitForTimeout(2500);
  await s('L-templates-image-1');
  log((await page.locator('main').innerText()).slice(0, 900));
  log(await page.locator('main a, main button').evaluateAll(x => x.map(e => (e.getAttribute('href')||'') + '|' + (e.getAttribute('aria-label')||'') + '|' + e.textContent.trim().slice(0,30)).join('\n')));
};
