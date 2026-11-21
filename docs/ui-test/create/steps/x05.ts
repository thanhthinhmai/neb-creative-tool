// @ts-nocheck
import { login } from './login.ts';
export default async ({ page, shot, log }) => {
  await login(page);
  await page.goto('http://127.0.0.1:3211/edit-video/d8a1baf9-a02e-4805-a66a-a3986d6b881d'); await page.waitForTimeout(3000);
  await page.locator('main textarea').fill('Trim the video to 4 seconds.');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.waitForTimeout(15000);
  await shot('x-ev-noclaude2');
  const t = await page.locator('main').innerText();
  log(t.slice(t.lastIndexOf('Trim the video')).slice(0, 400));
  await page.goto('http://127.0.0.1:3211/copywriter'); await page.waitForTimeout(3000);
  log('copywriter notice:', (await page.locator('main').innerText()).match(/The AI Copywriter has[^\n]*/)?.[0]);
};
