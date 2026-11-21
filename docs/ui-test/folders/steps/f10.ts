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
  await page.goto('http://127.0.0.1:3210/runs/a7834a1d-27cc-4839-a73d-702e9a7abddb');
  await page.waitForTimeout(5000);
  log('run header: ' + (await page.locator('header').first().innerText()).replace(/\n+/g, ' | '));
  await shot('run-blocked');
  await page.goto('http://127.0.0.1:3210/social/01d07182-8b1c-45cb-8100-3e0fb416f94f');
  await page.waitForTimeout(5000);
  log('social header: ' + (await page.locator('main header').first().innerText()).replace(/\n+/g, ' | '));
  await shot('social-blocked');
  await page.goto('http://127.0.0.1:3210/folders');
  await page.waitForTimeout(2000);
  await page.getByRole('link', { name: 'UI test Spring sale' }).first().click();
  await page.waitForTimeout(3000);
  log('current in menu: ' + (await page.locator('aside a[aria-current=page]').allInnerTexts()).join(','));
  await page.getByRole('link', { name: 'Videos' }).first().click();
  await page.waitForTimeout(3000);
  log('after Videos: ' + page.url() + ' current: ' + (await page.locator('aside a[aria-current=page]').allInnerTexts()).join(','));
  await shot('videos-again');
};
