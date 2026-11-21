// @ts-nocheck
export default async ({ page, shot, log }) => {
  const inputs = page.locator('input');
  await inputs.nth(0).fill('uitest');
  await inputs.nth(1).fill('uitest-pass-123');
  await inputs.nth(2).fill('uitest-pass-12X');
  const btn = page.getByRole('button', { name: /Create the owner account/ });
  log('enabled (mismatch):', await btn.isEnabled());
  await shot('mismatch');
  if (await btn.isEnabled()) { await btn.click(); await page.waitForTimeout(1500); await shot('mismatch-submitted'); log((await page.locator('form').innerText())); }
  await inputs.nth(2).fill('uitest-pass-123');
  await btn.click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await page.waitForLoadState('networkidle');
  await shot('after-create');
  log(page.url());
};
