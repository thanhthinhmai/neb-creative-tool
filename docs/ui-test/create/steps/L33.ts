// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/accounts'); await page.waitForTimeout(2000);
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').slice(0, 400));
  await page.getByRole('tab', { name: /API keys/ }).or(page.getByRole('link', { name: /API keys/ })).first().click();
  await page.waitForTimeout(2500);
  log(page.url());
  await s('B-apikeys');
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').slice(0, 2500));
  log(await page.locator('main button[aria-haspopup="menu"]').evaluateAll(x => x.map(e => e.getAttribute('aria-label'))));
};
