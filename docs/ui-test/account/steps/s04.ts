// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  log('menu after Esc:', await page.getByText('Change password').count());
  if (await page.getByText('Change password').count()) { await page.mouse.click(700, 300); await page.waitForTimeout(300); log('after outside click', await page.getByText('Change password').count()); }
  await page.getByText('uitest', { exact: true }).click();
  await page.getByText('Change password').click();
  await page.waitForLoadState('networkidle');
  await shot('change-password');
  log(page.url());
  log(await page.locator('main, body').first().innerText());
};
