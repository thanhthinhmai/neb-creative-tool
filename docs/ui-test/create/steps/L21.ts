// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.keyboard.press('Escape');
  await page.locator('button[aria-label="Download and save"]').click(); await page.waitForTimeout(400);
  log(await page.getByRole('menu').innerText());
  await s('L-static-dl-menu');
};
