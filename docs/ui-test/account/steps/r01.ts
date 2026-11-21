// @ts-nocheck
export default async ({ page, shot, log }) => {
  if (page.url().includes('/login')) {
    const inputs = page.locator('input');
    await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123');
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  }
  await page.goto('http://127.0.0.1:3211/accounts');
  await page.getByText('Checking accounts').waitFor({ state: 'detached', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await shot('retest-accounts');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Google Flow'), t.indexOf('Grok · browser')));
};
