// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForTimeout(3000);
  log(page.url());
  log((await page.locator('body').innerText()).slice(0, 1500));
  await shot('first-screen');
};
