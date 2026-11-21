// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=worker'); await page.waitForTimeout(3000);
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(230, 1200));
  await shot('C-worker-jobs');
};
