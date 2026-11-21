// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await page.locator('input[type=file][accept^="image"]').setInputFiles([M + 'product.jpg', M + 'frame.jpg']);
  log('name kept:', await page.getByPlaceholder('Custom Hockey Jersey').inputValue());
  await page.getByRole('button', { name: /Analyse/ }).click();
  await page.getByText(/shots kept/).waitFor({ timeout: 180000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await shot('u-shotplan');
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2500);
  await shot('u-step4');
  log(page.url(), (await page.locator('main').innerText()).slice(0, 3000));
};
