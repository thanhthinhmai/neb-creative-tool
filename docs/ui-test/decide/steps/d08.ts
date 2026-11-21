// @ts-nocheck
// B on Static Ads: upload a picture, share it: the link panel uses the Public URL.
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/static'); await page.waitForTimeout(2000);
  await page.locator('main input[type=file][accept^="image"]').first().setInputFiles(M + 'frame.jpg');
  await page.waitForTimeout(6000);
  log(page.url());
  log('buttons', await page.locator('main button').evaluateAll(s => s.map(x => x.innerText.trim()).filter(Boolean)));
  await shot('static-uploaded');
};
