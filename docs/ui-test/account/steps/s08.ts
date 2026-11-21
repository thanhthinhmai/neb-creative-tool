// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('link', { name: 'Account' }).click();
  await page.waitForURL(/accounts/);
  await page.waitForTimeout(4000);
  await shot('accounts');
  log(await page.locator('main').innerText());
  await page.mouse.wheel(0, 900); await page.waitForTimeout(400); await shot('accounts-2');
  await page.mouse.wheel(0, 900); await page.waitForTimeout(400); await shot('accounts-3');
  await page.mouse.wheel(0, 2000); await page.waitForTimeout(400); await shot('accounts-4');
};
