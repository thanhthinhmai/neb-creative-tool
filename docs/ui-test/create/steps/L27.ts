// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(2000);
  const card = page.locator('div').filter({ has: page.getByText('UI Test Water Bottle renamed', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Share for review' }).click();
  await page.waitForTimeout(2000);
  await s('L-shared-toast');
  const url = await page.evaluate(() => navigator.clipboard.readText()).catch(e => 'clipboard: ' + e.message);
  log('LINK', url);
  await card.getByRole('button', { name: 'More' }).click();
  log(await page.getByRole('menu').innerText());
  await page.keyboard.press('Escape');
  log((await card.innerText()).replace(/\s+/g, ' '));
};
