// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Create video/ }).click();
  await page.waitForTimeout(6000);
  log(page.url());
  await shot('v-created');
  log((await page.locator('main').innerText()).slice(0, 2500));
};
