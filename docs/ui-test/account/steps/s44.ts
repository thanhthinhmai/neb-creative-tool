// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=backup');
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).split('Licenses')[1]);
  for (const y of [800, 800, 800]) { await page.mouse.wheel(0, y); await page.waitForTimeout(300); await shot('backup-scroll'); }
};
