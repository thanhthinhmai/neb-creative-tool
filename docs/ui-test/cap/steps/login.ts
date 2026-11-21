// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/');
  await page.waitForTimeout(3000);
  log(page.url());
  const u = page.locator('input[name="username"], input[autocomplete="username"]').first();
  if (await u.count()) {
    await u.fill('uitest');
    await page.locator('input[type="password"]').first().fill('uitest-pass-123');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(4000);
  }
  log(page.url());
  log((await page.locator('body').innerText()).slice(0, 1500));
  await shot('after-login');
};
