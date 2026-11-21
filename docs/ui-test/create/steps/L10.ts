// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.mouse.click(616, 612);
  await page.waitForTimeout(1500);
  log(await page.locator('video').first().evaluate(v => ({ t: v.currentTime, paused: v.paused })));
  await s('L-editor-playing');
  await page.waitForTimeout(2000);
  log(await page.locator('video').first().evaluate(v => ({ t: v.currentTime, paused: v.paused, ended: v.ended })));
};
