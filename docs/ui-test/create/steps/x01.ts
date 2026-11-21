// @ts-nocheck
import { login } from './login.ts';
export default async ({ page, shot, log }) => {
  await login(page);
  // 1. copywriter popovers close on Escape
  await page.goto('http://127.0.0.1:3211/copywriter'); await page.waitForTimeout(3000);
  for (const name of [/^Create$/, /^Skills$/, /^Context/]) {
    await page.getByRole('button', { name }).click(); await page.waitForTimeout(500);
    const before = await page.locator('div.fixed.inset-0.z-10').count();
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    log(String(name), 'open', before, 'after Escape', await page.locator('div.fixed.inset-0.z-10').count());
  }
  // 2. edit video agent without Claude
  await page.goto('http://127.0.0.1:3211/edit-video/d8a1baf9-a02e-4805-a66a-a3986d6b881d'); await page.waitForTimeout(3000);
  await page.locator('main textarea').fill('Remove the last shot.');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.waitForTimeout(20000);
  await shot('x-ev-noclaude');
  const t = await page.locator('main').innerText();
  log(t.slice(t.lastIndexOf('Remove the last shot.')).slice(0, 600));
};
