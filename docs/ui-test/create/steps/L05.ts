// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.mouse.wheel(0, 2000); await page.waitForTimeout(500);
  await s('L-menu-scrolled');
  const box = await page.getByRole('menu').boundingBox(); log('menu box', box, await page.evaluate(() => innerHeight));
};
