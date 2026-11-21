// @ts-nocheck
export default async ({ page, shot, log }) => {
  const row = page.locator('tr').filter({ hasText: 'Remakes at once' });
  await row.getByRole('button', { name: 'Reset' }).click();
  await page.waitForTimeout(1200);
  log('after reset:', await row.locator('input').inputValue(), (await row.innerText()).replace(/\s+/g, ' '));
  const fr = page.locator('tr').filter({ has: page.getByText('Google Flow', { exact: true }) });
  log('rows', await fr.count());
  const ins = fr.first().locator('input[type=number], input:not([type=checkbox])');
  log(await ins.evaluateAll(e => e.map(x => x.value)));
  await ins.nth(0).fill('25');
  await fr.first().getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1200);
  await page.reload(); await page.waitForTimeout(2500);
  const v = await page.locator('tr').filter({ has: page.getByText('Google Flow', { exact: true }) }).first().locator('input:not([type=checkbox])').nth(0).inputValue();
  log('flow wait after reload', v);
  const f2 = page.locator('tr').filter({ has: page.getByText('Google Flow', { exact: true }) }).first();
  await f2.locator('input:not([type=checkbox])').nth(0).fill('20');
  await f2.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1200);
  log('restored', await f2.locator('input:not([type=checkbox])').nth(0).inputValue());
  await page.mouse.wheel(0, 900); await page.waitForTimeout(300);
  await shot('pacing-lower');
};
