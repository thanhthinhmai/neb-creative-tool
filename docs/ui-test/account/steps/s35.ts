// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/accounts?tab=keys');
  await page.waitForTimeout(2500);
  const sw = page.locator('main [role=switch], main input[type=checkbox]');
  log('switches', await sw.count());
  const last = sw.last();
  await last.scrollIntoViewIfNeeded();
  await last.click(); await page.waitForTimeout(1200);
  await shot('key-off');
  log((await page.locator('main').innerText()).slice(-300));
  await last.click(); await page.waitForTimeout(1200);
  await page.goto('http://127.0.0.1:3211/settings?tab=activity');
  await page.waitForTimeout(2500);
  await shot('activity-2');
  const t = await page.locator('main').innerText();
  log(t.split('By hand')[1]);
};
