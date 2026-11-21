// @ts-nocheck
import { snapper } from './_snap';
import { login } from './login';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/settings?tab=pacing'); await login(page);
  await page.goto('http://127.0.0.1:3211/settings?tab=pacing'); await page.waitForTimeout(2500);
  await s('R-pacing');
  await page.goto('http://127.0.0.1:3211/static/463c9b9c-2685-476d-be55-f1e38ad0c397'); await page.waitForTimeout(3000);
  await page.locator('button[aria-label="Download and save"]').click(); await page.waitForTimeout(400);
  await s('R-static-menu');
  await page.getByRole('menuitem', { name: /Save the reference only/ }).click({ trial: true });
  await page.getByRole('menuitem', { name: /Save to library as a template/ }).click({ trial: true });
  log('both items clickable (no overlap)');
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(2000);
  const card = page.locator('div').filter({ has: page.getByText('UI Test Water Bottle renamed', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click(); await page.mouse.wheel(0, 2000); await page.waitForTimeout(400);
  await s('R-video-menu');
  await page.keyboard.press('Escape');
};
