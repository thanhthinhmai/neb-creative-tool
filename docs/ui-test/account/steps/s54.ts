// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=licenses'); await page.waitForTimeout(3000);
  await shot('licenses');
  log((await page.locator('main').innerText()).split('Licenses').slice(-1)[0].slice(0, 1200));
  await page.goto('http://127.0.0.1:3211/settings?tab=usage'); await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 700); await page.waitForTimeout(300);
  await shot('usage-lower');
};
