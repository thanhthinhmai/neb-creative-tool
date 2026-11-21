// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/runs/ef2a11c6-df82-4cdf-a03a-42ea7ec86251');
  await page.waitForTimeout(3000);
  await s('L-run-page');
  log((await page.locator('main').innerText()).slice(0, 1500));
  const vids = page.locator('video');
  log('videos', await vids.count());
  for (let i = 0; i < await vids.count(); i++) log(i, await vids.nth(i).getAttribute('src'));
};
