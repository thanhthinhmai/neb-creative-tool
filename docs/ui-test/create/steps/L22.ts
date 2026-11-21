// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  if (!(await page.getByRole('menu').count())) { await page.locator('button[aria-label="Download and save"]').click(); await page.waitForTimeout(400); }
  await page.getByRole('menuitem', { name: /Save to library as a template/ }).click();
  await page.waitForTimeout(2500);
  const d = page.getByRole('dialog');
  if (await d.count()) { log('DIALOG', await d.innerText()); await s('L-static-save-dialog'); }
  else { log((await page.locator('body').innerText()).replace(/\s+/g,' ').slice(0,300)); await s('L-static-saved'); }
};
