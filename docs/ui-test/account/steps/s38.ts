// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByText('Sign out').click();
  await page.waitForURL(/\/login/);
  await page.waitForTimeout(1500);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('uitest-member');
  await inputs.nth(1).fill('member-pass-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.waitForTimeout(2500);
  await shot('member-home');
  log(page.url(), (await page.locator('nav, aside').first().innerText()));
  for (const u of ['/accounts', '/settings', '/settings?tab=users', '/desktop']) {
    await page.goto('http://127.0.0.1:3211' + u);
    await page.waitForTimeout(2000);
    log(u, '->', page.url(), '|', (await page.locator('main').innerText().catch(() => page.locator('body').innerText())).slice(0, 200).replace(/\s+/g, ' '));
    await shot('member-' + u);
  }
};
