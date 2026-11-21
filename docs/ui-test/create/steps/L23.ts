// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/static/463c9b9c-2685-476d-be55-f1e38ad0c397'); await page.waitForTimeout(3000);
  if (!(await page.getByRole('menu').count())) { await page.locator('button[aria-label="Download and save"]').click(); await page.waitForTimeout(400); }
  await page.getByRole('menuitem', { name: /Save to library as a template/ }).click({ position: { x: 20, y: 6 } });
  await page.waitForTimeout(3000);
  const d = page.getByRole('dialog');
  if (await d.count()) { log('DIALOG', await d.innerText()); }
  log((await page.locator('body').innerText()).replace(/\s+/g,' ').slice(0,400));
  await s('L-static-saved');
};
