// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(4000);
  await page.getByText(/Continue/).first().click();
  await page.waitForTimeout(6000);
  log(page.url());
  log((await page.locator('main').innerText()).slice(0, 6000));
  await shot('c1-continue');
};
