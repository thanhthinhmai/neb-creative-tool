// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/videos');
  const card = page.locator('div').filter({ has: page.getByText('UI test cancel', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  log(await page.getByRole('menu').innerText());
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').waitFor();
  await s('L-delete-confirm');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.waitForTimeout(2500);
  await s('L-deleted');
  const t = await page.locator('main').innerText();
  log('still listed?', /UI test cancel\n/.test(t + '\n'), t.replace(/\s+/g, ' ').slice(250, 700));
};
