// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForTimeout(500);
  await shot('change-password-2');
  const pw = page.locator('input[type=password]');
  // wrong current
  await pw.nth(0).fill('wrong-password-1');
  await pw.nth(1).fill('short');
  await shot('pw-short-hint');
  await pw.nth(1).fill('uitest-pass-456');
  await pw.nth(2).fill('uitest-pass-456');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.waitForTimeout(1500);
  await shot('pw-wrong-current');
  log(await page.locator('form').innerText());
  await pw.nth(0).fill('uitest-pass-123');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.waitForTimeout(1500);
  await shot('pw-changed');
  log(await page.locator('body').innerText().then(t => t.slice(-400)));
};
