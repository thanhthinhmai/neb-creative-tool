// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/create'); await page.waitForTimeout(3000);
  await page.getByText('UGC', { exact: true }).first().click();
  // wrong file type on the reference input
  await page.locator('input[type=file][accept^="video"]').setInputFiles(M + 'bad.txt');
  await page.waitForTimeout(500);
  log('label after bad file:', await page.locator('label').filter({ has: page.locator('input[type=file][accept^="video"]') }).innerText());
  log('next disabled', await page.getByRole('button', { name: /Next/ }).isDisabled());
  await shot('u-badfile');
  await page.locator('input[type=file][accept^="video"]').setInputFiles(M + 'clip6.mp4');
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(800);
  await page.getByPlaceholder('Custom Hockey Jersey').fill('UI Test UGC Bottle');
  await page.locator('input[type=file][accept^="image"]').setInputFiles([M + 'bad.txt']);
  await page.waitForTimeout(800);
  await shot('u-badphoto');
  log('next disabled with txt photo', await page.getByRole('button', { name: /Analyse|Next/ }).isDisabled());
};
