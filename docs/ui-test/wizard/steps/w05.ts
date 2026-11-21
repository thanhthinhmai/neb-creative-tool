// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForTimeout(1500);
  await shot('app-first-screen');
  log(page.url(), (await page.locator('body').innerText()).slice(0, 200));
  const inputs = page.locator('input');
  await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123'); await inputs.nth(2).fill('uitest-pass-123');
  await page.getByRole('button', { name: /Create the owner account/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await page.goto(new URL('/settings?tab=webhooks', page.url()).href); await page.waitForTimeout(3000);
  log('public url:', await page.locator('main input').first().inputValue());
  await page.goto(new URL('/accounts', page.url()).href); await page.waitForTimeout(4000);
  await shot('wizard-accounts-empty');
  log((await page.locator('main').innerText()).slice(0, 1500));
};
