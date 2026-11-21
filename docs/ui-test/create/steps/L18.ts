// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3211/static'); await page.waitForTimeout(2500);
  await s('L-static-home');
  log((await page.locator('main').innerText()).slice(0, 1200));
  const links = await page.locator('main a').evaluateAll(as => as.map(a => a.getAttribute('href') + ' | ' + a.textContent.trim().slice(0,40)));
  log(links.join('\n'));
};
