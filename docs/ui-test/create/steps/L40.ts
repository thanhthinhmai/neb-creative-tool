// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/desktop'); await page.waitForTimeout(2000);
  log('title', await page.title());
  await s('B-desktop-page');
  log((await page.locator('body').innerText()).slice(0, 600));
};
