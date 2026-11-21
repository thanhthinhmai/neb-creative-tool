// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByRole('link', { name: 'Use' }).click();
  await page.waitForURL(/\/static/); await page.waitForTimeout(3000);
  await s('L-template-use');
  log(page.url(), (await page.locator('main').innerText()).slice(0, 1500));
};
