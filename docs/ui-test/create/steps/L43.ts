// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(2500);
  log('toasts1', await page.locator('[aria-live="polite"]').innerText());
  await page.getByRole('button', { name: 'Send test' }).click();
  await page.waitForTimeout(6000);
  log('toasts2', await page.locator('[aria-live="polite"]').innerText());
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').match(/.{0,120}(bot token|401).{0,120}/g));
  await s('B-notif-test');
};
