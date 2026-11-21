// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2000);
  await shot('v-step5');
  log('---- step5', (await page.locator('main').innerText()).slice(0, 3500));
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => (x.getAttribute('aria-label')||x.name) + '=' + x.value + ' [' + [...x.options].map(o=>o.value).join(',') + ']')));
};
