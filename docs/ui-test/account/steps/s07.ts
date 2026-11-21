// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('uitest', { exact: true }).click();
  await page.getByText('Change password').click();
  await page.waitForURL(/password/);
  await page.waitForTimeout(800);
  const pw = page.locator('input[type=password]');
  await pw.nth(0).fill('uitest-pass-456');
  await pw.nth(1).fill('uitest-pass-123');
  await pw.nth(2).fill('uitest-pass-12');
  await page.waitForTimeout(200);
  await shot('pw-mismatch');
  log(await page.locator('form').innerText());
  await pw.nth(2).fill('uitest-pass-123');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByText('Password changed').waitFor({ timeout: 10000 });
  log('changed back');
};
