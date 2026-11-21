// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Create video/ }).click();
  await page.waitForTimeout(10000);
  log(page.url());
  log((await page.locator('main').innerText()).slice(0, 2000));
  await shot('c10-created');
};
