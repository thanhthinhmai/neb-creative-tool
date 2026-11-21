// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/login');
  await page.waitForTimeout(1500);
  if (page.url().includes('/login')) {
    await page.locator('input[name=username], input[autocomplete=username]').first().fill('uitest');
    await page.locator('input[type=password]').first().fill('uitest-pass-123');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(3000);
  }
  await page.goto('http://127.0.0.1:3210/folders');
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).slice(0, 1500));
  log('sidebar: ' + (await page.locator('aside').first().innerText()).replace(/\n/g, ' | '));
  await shot('folders-empty');
};
