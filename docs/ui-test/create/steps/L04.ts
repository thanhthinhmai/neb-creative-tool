// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/videos');
  const card = page.locator('div').filter({ has: page.getByText('UI Test Water Bottle clone', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.scrollIntoViewIfNeeded();
  await card.getByRole('button', { name: 'More' }).click();
  await page.waitForTimeout(500);
  log((await page.getByRole('menu').innerText()));
  await s('L-card-menu');
};
