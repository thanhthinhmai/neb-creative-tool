// @ts-nocheck
export default async ({ page, shot, log }) => {
  const inputs = page.locator('input');
  await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123'); await inputs.nth(2).fill('uitest-pass-123');
  await page.getByRole('button', { name: /create the owner/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await page.waitForTimeout(2000);
  log(page.url());
  log((await page.locator('body').innerText()).slice(0, 2000));
  await shot('home');
};
