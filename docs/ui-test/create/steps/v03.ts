// @ts-nocheck
export default async ({ page, shot, log }) => {
  if (page.url().includes('/login')) {
    const inputs = page.locator('input');
    await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123');
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  }
  await page.goto('http://127.0.0.1:3211/create?project=f5f7049b-fec1-4041-a22b-8ed023e919e7'); await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForTimeout(15000);
  await shot('v-retry-analysis');
  log((await page.locator('main').innerText()).slice(0, 800));
};
