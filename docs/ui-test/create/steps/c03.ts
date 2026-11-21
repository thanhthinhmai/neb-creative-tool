// @ts-nocheck
export default async ({ page, shot, log }) => {
  for (let i = 0; i < 3; i++) { await page.getByRole('button', { name: 'Skip', exact: true }).nth(1).click(); await page.waitForTimeout(900); }
  log((await page.locator('main').innerText()).match(/\d+ of \d+ shots kept/)?.[0]);
  log((await page.locator('main').innerText()).match(/Estimate[\s\S]{0,80}/)?.[0]);
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2000);
  log('---- step4', (await page.locator('main').innerText()).slice(0, 1200));
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2500);
  await shot('C-step5');
  log('---- step5', (await page.locator('main').innerText()).slice(0, 3500));
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => (x.getAttribute('aria-label')||x.name) + '=' + x.value + ' [' + [...x.options].map(o=>o.value + ':' + o.textContent + (o.disabled?'(disabled)':'')).join(' | ') + ']')));
};
