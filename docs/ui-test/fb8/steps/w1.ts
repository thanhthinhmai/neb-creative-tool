// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/create');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 900));
  await shot('create-start');
};
