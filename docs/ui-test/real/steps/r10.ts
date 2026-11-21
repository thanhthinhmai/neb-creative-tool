// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/create'); await page.waitForTimeout(3000);
  await page.getByText('Short reel, on-screen text', { exact: false }).click();
  await page.locator('main input[type=file][accept^="video"]').setInputFiles(M + 'clip6.mp4');
  await page.waitForTimeout(4000);
  log((await page.locator('main').innerText()).match(/SUMMARY[\s\S]*/)?.[0].replace(/\s+/g, ' '));
  await shot('soc-step1');
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2000);
  await page.getByPlaceholder('Custom Hockey Jersey').fill('UI test bottle');
  await page.locator('input[type=file][accept^="image"]').setInputFiles([M + 'product.jpg']);
  await page.waitForTimeout(800);
  await page.locator('textarea').first().fill('Blue stainless steel bottle, 750 ml\nBlack screw cap');
  await shot('soc-step2');
  log((await page.locator('main').innerText()).slice(0, 1500));
};
