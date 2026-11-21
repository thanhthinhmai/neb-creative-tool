// @ts-nocheck
export default async ({ page, shot, log }) => {
  log(page.url());
  if (page.url().includes('/login')) {
    log(await page.locator('body').innerText());
    const inputs = page.locator('input');
    await inputs.nth(0).fill('uitest');
    await inputs.nth(1).fill('uitest-pass-123');
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  }
  await page.goto('http://127.0.0.1:3211/accounts');
  const t0 = Date.now();
  await page.getByText('Checking accounts').waitFor({ state: 'detached', timeout: 60000 }).catch(() => {});
  log('loaded in', Date.now() - t0, 'ms');
  await page.waitForTimeout(1000);
  await shot('accounts-after-fix');
  log(await page.locator('main').innerText());
};
