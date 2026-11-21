// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(2000);
  const card = page.locator('div').filter({ has: page.getByText('UI lib delete test', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.waitForTimeout(2500);
  log('toasts', await page.locator('[aria-live="polite"]').innerText());
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(2500);
  log('edit list', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(300));
  await s('R-editvideo-after-delete');
  await page.goto('http://127.0.0.1:3211/edit-video/bd7b6014-8bde-4e7c-87b3-8820cd82e31f'); await page.waitForTimeout(2500);
  log('old page', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 200));
};
