// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('tab', { name: 'General', exact: true }).or(page.getByRole('button', { name: 'General', exact: true })).first().click();
  await page.waitForTimeout(2000);
  const selects = page.locator('main select');
  const n = await selects.count();
  for (let i = 0; i < n; i++) {
    const s = selects.nth(i);
    log(i, await s.isDisabled(), await s.inputValue(), await s.locator('option').allInnerTexts());
  }
  // change "Claude model · video" (index 4 probably)
  const target = page.locator('main div').filter({ has: page.getByText('Claude model · video', { exact: true }) }).locator('select').last();
  const opts = await target.locator('option').evaluateAll(os => os.map(o => o.value));
  const before = await target.inputValue();
  const pick = opts.find(v => v !== before && v);
  log('change', before, '->', pick);
  await target.selectOption(pick);
  await page.waitForTimeout(1500);
  await shot('general-changed');
  log(await page.locator('[data-sonner-toast], [role=status]').allInnerTexts().catch(() => []));
  await page.reload();
  await page.waitForTimeout(2500);
  const after = await page.locator('main div').filter({ has: page.getByText('Claude model · video', { exact: true }) }).locator('select').last().inputValue();
  log('after reload', after, after === pick ? 'STICKS' : 'LOST');
  await shot('general-reloaded');
  globalThis.__before = before;
};
