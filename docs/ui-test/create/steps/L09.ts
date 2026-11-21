// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByRole('link', { name: 'Open in Editor' }).or(page.getByRole('button', { name: 'Open in Editor' })).first().click();
  await page.waitForURL(/\/editor\//, { timeout: 20000 });
  await page.waitForTimeout(4000);
  await s('L-editor');
  log(page.url());
  const vids = page.locator('video');
  log('videos', await vids.count());
  for (let i = 0; i < await vids.count(); i++) log(i, await vids.nth(i).evaluate(v => ({ src: v.currentSrc, rs: v.readyState, d: v.duration })));
  log((await page.locator('body').innerText()).slice(0, 1200));
};
