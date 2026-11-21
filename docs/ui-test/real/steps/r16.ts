// @ts-nocheck
export default async ({ page, shot, log }) => {
  log((await page.locator('main').innerText()).slice(0, 5000));
  await shot('soc-frame-review');
};
