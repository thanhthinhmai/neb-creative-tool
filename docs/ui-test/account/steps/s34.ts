// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=activity');
  await page.waitForTimeout(2500);
  await shot('activity');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('What happened')));
  const sel = page.locator('main select').first();
  if (await sel.count()) { log(await sel.locator('option').allInnerTexts()); }
  await page.getByRole('button', { name: 'Proxy down', exact: true }).click().catch(() => log('no proxy-down chip button'));
  await page.waitForTimeout(800);
  await shot('activity-filter');
  log((await page.locator('main').innerText()).split('By hand')[1]);
};
