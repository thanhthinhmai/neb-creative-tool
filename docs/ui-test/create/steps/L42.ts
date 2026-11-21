// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByPlaceholder(/Bot token/).fill('123456:ABCfakeTOKENfortest');
  await page.getByPlaceholder(/Chat id/).fill('123456789');
  await page.getByRole('button', { name: 'Send test' }).click();
  await page.waitForTimeout(6000);
  log('toasts', await page.locator('[aria-live="polite"]').innerText());
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').match(/.{0,200}(token|401|Telegram).{0,200}/g));
  await s('B-notif-test');
};
