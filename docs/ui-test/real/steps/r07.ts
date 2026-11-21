// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=general'); await page.waitForTimeout(3000);
  log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 2500));
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => (x.getAttribute('aria-label')||x.name||x.id) + '=' + x.value)));
  await shot('general');
  const qc = page.getByRole('tab', { name: /QC/ }).or(page.getByRole('link', { name: /QC/ })).or(page.getByRole('button', { name: /QC & auto-fix/ }));
  await qc.first().click(); await page.waitForTimeout(2500);
  log('QC:', (await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 3500));
  log('checks', await page.locator('main input[type=checkbox], main [role=switch]').evaluateAll(s => s.map(x => (x.getAttribute('aria-label')||x.name||x.id) + '=' + (x.checked ?? x.getAttribute('aria-checked')))));
  await shot('qc-settings');
};
