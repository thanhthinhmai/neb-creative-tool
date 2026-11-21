// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.locator('textarea').first().fill('This bottle keeps water cold all day. Grab yours now.');
  await page.getByPlaceholder('Run name').fill('UI test script ad').catch(() => log('no run name input'));
  await page.getByRole('button', { name: /Choose a style/ }).click(); await page.waitForTimeout(1500);
  await shot('s-style');
  log((await page.locator('main').innerText()).slice(0, 2000));
};
