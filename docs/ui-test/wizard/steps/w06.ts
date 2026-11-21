// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Connect to the team/ }).click();
  await page.locator('#server').fill('not a url');
  await page.locator('#test').click();
  await page.waitForTimeout(2000);
  await shot('client-bad-fixed');
  log(await page.locator('body').innerText());
};
