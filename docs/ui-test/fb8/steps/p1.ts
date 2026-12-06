// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/login');
  await page.waitForLoadState('networkidle');
  log('url ' + page.url());
  const inputs = page.locator('input');
  log('inputs ' + (await inputs.count()));
  await shot('login');
  if (/login/.test(page.url())) {
    await page.locator('input').nth(0).fill('uitest');
    await page.locator('input[type=password]').first().fill('uitest-pass-123');
    const pw2 = page.locator('input[type=password]').nth(1);
    if (await pw2.count()) await pw2.fill('uitest-pass-123');
    await page.locator('button[type=submit], button:has-text("Sign in"), button:has-text("Create")').first().click();
    await page.waitForTimeout(2500);
  }
  await page.goto('http://127.0.0.1:3210/settings?tab=pacing');
  await page.waitForLoadState('networkidle');
  await page.getByText('At the same time').first().scrollIntoViewIfNeeded();
  await shot('pacing');
};
