// @ts-nocheck
export default async ({ page, shot, log }) => {
  const t0 = Date.now();
  await page.getByText('Testing…').waitFor({ state: 'detached', timeout: 90000 }).catch(() => log('still testing after 90s'));
  log('waited', Date.now() - t0);
  await page.waitForTimeout(800);
  await shot('proxy-result');
  log(await page.locator('main').innerText());
};
