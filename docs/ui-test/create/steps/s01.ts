// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForLoadState('networkidle');
  log(page.url(), await page.evaluate(() => [window.innerWidth, window.innerHeight]));
  log((await page.locator('body').innerText()).slice(0, 1500));
  await shot('first-screen');
};
