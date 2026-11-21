// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForLoadState('networkidle');
  log(await page.title(), page.url());
  await shot('first-screen');
};
