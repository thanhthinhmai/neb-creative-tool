// @ts-nocheck
export default async ({ page, shot, log }) => {
  log(page.url());
  await page.goto('http://127.0.0.1:3210/login'); await page.waitForTimeout(2000);
  const inputs = page.locator('input');
  log('inputs', await inputs.count());
  await inputs.nth(0).fill('uitest');
  await inputs.nth(1).fill('uitest-pass-123');
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(3000);
  await shot('videos');
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 1500));
};
