// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const card = page.locator('div').filter({ has: page.getByText('UI Test Water Bottle renamed', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Stop sharing' }).click();
  await page.waitForTimeout(2000);
  await s('L-unshared');
  await page.goto('http://127.0.0.1:3211/share/video/1dadc15b1aa41d594fe54d26'); await page.waitForTimeout(2500);
  await s('L-share-after-stop');
  log((await page.locator('body').innerText()).slice(0, 600));
  log('videos', await page.locator('video').count());
};
