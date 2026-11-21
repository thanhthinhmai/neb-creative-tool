// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.waitForTimeout(300);
  log('member menu:', await page.locator('[role=menu]').innerText());
  await page.getByText('Sign out').click();
  await page.waitForURL(/\/login/);
  await page.waitForTimeout(1500);
  const inputs = page.locator('input');
  await inputs.nth(0).fill('uitest');
  await inputs.nth(1).fill('uitest-pass-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.goto('http://127.0.0.1:3211/settings?tab=users');
  await page.waitForTimeout(2000);
  log((await page.locator('main').innerText()).split('Actions')[1]);
  await page.getByRole('button', { name: /More for uitest-member|uitest-member/ }).last().click();
  await page.waitForTimeout(300);
  log('member row menu:', await page.locator('[role=menu]').innerText());
  await shot('member-row-menu');
};
