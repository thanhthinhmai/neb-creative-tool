// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: 'Rename' }).click();
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).includes('UI Test Water Bottle renamed') ? 'renamed shown' : 'NOT shown');
  await s('L-renamed');
};
