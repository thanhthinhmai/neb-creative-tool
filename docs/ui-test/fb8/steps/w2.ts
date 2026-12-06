// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/login');
  await page.waitForLoadState('networkidle');
  if (/login/.test(page.url())) {
    await page.locator('input').nth(0).fill('uitest');
    await page.locator('input[type=password]').first().fill('uitest-pass-123');
    await page.locator('button[type=submit]').first().click();
    await page.waitForTimeout(2500);
  }
  await page.goto('http://127.0.0.1:3210/create');
  await page.waitForLoadState('networkidle');
  await page.getByText('UGC', { exact: true }).first().click();
  await page.getByText('A saved template').first().click();
  await page.waitForTimeout(1500);
  await shot('w2-templates');
  await page.getByText('Texas Longhorns 5 template').first().click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.waitForTimeout(1000);
  log('step2: ' + (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 400));
  await shot('w2-product');
};
