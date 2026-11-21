// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/accounts'); await page.waitForTimeout(8000);
  log((await page.locator('main').innerText()).slice(0, 6000));
  await shot('accounts');
  await page.mouse.wheel(0, 900); await page.waitForTimeout(800); await shot('accounts-2');
  await page.mouse.wheel(0, 900); await page.waitForTimeout(800); await shot('accounts-3');
};
