// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.waitFor();
  const inp = dlg.getByRole('textbox').first();
  log('current', await inp.inputValue());
  await inp.fill('UI Test Water Bottle renamed');
  await s('L-rename-dialog');
  await dlg.getByRole('button', { name: /save/i }).click();
  await page.waitForTimeout(2000);
  log((await page.locator('main').innerText()).includes('UI Test Water Bottle renamed') ? 'renamed shown' : 'NOT shown');
  await s('L-renamed');
};
