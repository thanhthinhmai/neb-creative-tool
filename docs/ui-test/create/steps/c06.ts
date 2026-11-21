// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3211/settings?tab=general'); await page.waitForTimeout(2500);
  await shot('C-general');
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(200, 2500));
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => (x.getAttribute('aria-label')||x.name||x.id) + '=' + x.value + ' [' + [...x.options].map(o=>o.value + (o.disabled?'(d)':'')).join(' | ') + ']')));
};
