// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Analyse/ }).click();
  await page.waitForTimeout(6000);
  await shot('u-analyse-badphoto');
  log(page.url(), (await page.locator('main').innerText()).slice(0, 1200));
};
