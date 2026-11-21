// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=general'); await page.waitForTimeout(2500);
  log(await page.locator('main select').evaluateAll(s => s.map(x => (x.getAttribute('aria-label') || x.name) + ' = ' + x.value + ' [' + [...x.options].map(o => o.value).join(',') + ']')));
  await shot('general');
};
