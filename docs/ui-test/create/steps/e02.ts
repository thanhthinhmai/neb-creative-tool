// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  const up = page.getByRole('button', { name: 'Upload and edit' });
  log('disabled empty', await up.isDisabled());
  await page.locator('main input[type=file]').setInputFiles(M + 'bad.txt');
  await page.waitForTimeout(500);
  log('disabled bad file', await up.isDisabled());
  await shot('ev-badfile');
  if (!(await up.isDisabled())) { await up.click(); await page.waitForTimeout(3000); await shot('ev-badfile-upload'); log((await page.locator('main').innerText()).slice(0, 800)); }
};
