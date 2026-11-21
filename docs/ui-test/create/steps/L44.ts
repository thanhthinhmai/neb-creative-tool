// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByPlaceholder(/Bot token/).fill('123456789:AAFakeTokenForUiTestOnly_abcdefghijk');
  await page.getByPlaceholder(/Chat id/).fill('123456789');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(2500);
  log('toasts1', await page.locator('[aria-live="polite"]').innerText());
  await page.getByRole('button', { name: 'Send test' }).click();
  await page.waitForTimeout(8000);
  log('toasts2', await page.locator('[aria-live="polite"]').innerText());
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').match(/.{0,120}(bot token|401).{0,120}/g));
  await s('B-notif-test');
};
