// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  const next = page.getByRole('button', { name: /Analyse the video|Next/ });
  log('next disabled step2 empty', await next.isDisabled());
  await page.getByPlaceholder('Custom Hockey Jersey').fill('UI Test Water Bottle');
  log('next disabled name only', await next.isDisabled());
  await page.locator('input[type=file][accept^="image"]').setInputFiles([M + 'product.jpg']);
  await page.waitForTimeout(800);
  log('next disabled name+photo', await next.isDisabled());
  await page.locator('textarea').first().fill('Blue stainless steel bottle, 750 ml\nBlack screw cap\nNo logo, no handle');
  await shot('v-step2');
  await next.click();
  await page.waitForTimeout(10000);
  await shot('v-after-analyse-click');
  log((await page.locator('main').innerText()).slice(0, 2000));
};
