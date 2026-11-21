// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(2000);
  const card = page.locator('div').filter({ has: page.getByText('UI test edit clip R', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const dlg = page.getByRole('dialog'); await dlg.waitFor();
  await dlg.getByRole('textbox').fill('UI test edit clip R2');
  await dlg.getByRole('button', { name: 'Rename' }).click();
  await page.waitForTimeout(2000);
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(2500);
  log('list shows', (await page.locator('main').innerText()).match(/UI test edit clip.*/g));
  await s('R-editvideo-renamed');
};
