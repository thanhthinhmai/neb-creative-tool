// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/static'); await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Clone an ad' }).first().click(); await page.waitForTimeout(1500);
  const clone = page.getByRole('button', { name: 'Clone it' });
  log('clone disabled empty', await clone.isDisabled());
  const files = page.locator('main input[type=file][accept^="image"]');
  await files.nth(0).setInputFiles(M + 'frame.jpg');
  await page.waitForTimeout(500);
  log('clone disabled ref only', await clone.isDisabled());
  await files.nth(1).setInputFiles(M + 'product.jpg');
  await page.waitForTimeout(500);
  log('clone disabled ref+product', await clone.isDisabled());
  await shot('st-form');
  if (await clone.isDisabled()) { log((await page.locator('main').innerText()).slice(0, 2500)); }
};
