// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForLoadState('networkidle');
  log(await page.title(), page.url(), await page.viewportSize());
  log(await page.evaluate(() => [window.innerWidth, window.innerHeight]));
  log((await page.locator('body').innerText()).slice(0, 1500));
  await shot('first-screen');
};
