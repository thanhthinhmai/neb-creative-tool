// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/templates'); await page.waitForTimeout(2500);
  await s('L-templates-empty');
  log((await page.locator('main').innerText()).slice(0, 800));
  await page.getByRole('tab', { name: /Image/ }).click().catch(()=>{}); await page.waitForTimeout(1000);
  await s('L-templates-image');
  log((await page.locator('main').innerText()).slice(0, 800));
  await page.goto('http://127.0.0.1:3211/folders'); await page.waitForTimeout(1500);
  await s('L-folders');
  log((await page.locator('main').innerText()).slice(0, 500));
};
