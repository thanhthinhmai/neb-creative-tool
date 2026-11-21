// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/create'); await page.waitForTimeout(3000);
  await page.getByText('VSL', { exact: true }).first().click();
  await page.getByText('A saved template').click(); await page.waitForTimeout(1000);
  await shot('t-template-empty');
  log((await page.locator('main').innerText()).slice(600, 1500));
  log('next disabled', await page.getByRole('button', { name: /Next/ }).isDisabled());
  await page.getByText('Only a script').click(); await page.waitForTimeout(500);
  await page.getByRole('button', { name: /script wizard/ }).click();
  await page.waitForTimeout(3000);
  log(page.url());
  await shot('script-wizard');
  log((await page.locator('main').innerText()).slice(0, 3000));
};
