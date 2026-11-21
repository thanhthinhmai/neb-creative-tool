// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/static'); await page.waitForTimeout(3000);
  log((await page.locator('main').innerText()).slice(0, 3000));
  await shot('static');
};
