// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/settings?tab=pacing'); await page.waitForTimeout(2500);
  await s('B-pacing');
  await page.mouse.wheel(0, 700); await page.waitForTimeout(500);
  await s('B-pacing-2');
};
