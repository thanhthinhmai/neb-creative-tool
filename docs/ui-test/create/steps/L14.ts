// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const card = page.locator('div').filter({ has: page.getByText('UI test edit clip', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const dlg = page.getByRole('dialog'); await dlg.waitFor();
  await dlg.getByRole('textbox').fill('UI test edit clip R');
  await dlg.getByRole('button', { name: 'Rename' }).click();
  await page.waitForTimeout(2000);
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(2500);
  await s('L-editvideo-list');
  log((await page.locator('main').innerText()).slice(0, 800));
};
