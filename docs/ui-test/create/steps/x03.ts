// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/create'); await page.waitForTimeout(3000);
  await page.getByText('UGC', { exact: true }).first().click();
  await page.locator('input[type=file][accept^="video"]').setInputFiles(M + 'clip6.mp4');
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(800);
  await page.getByPlaceholder('Custom Hockey Jersey').fill('UI Test UGC Captions');
  await page.locator('input[type=file][accept^="image"]').setInputFiles([M + 'product.jpg']);
  await page.getByRole('button', { name: /Analyse/ }).click();
  await page.getByText(/shots kept/).waitFor({ timeout: 180000 });
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2500);
  await shot('x-ugc-step4');
  const t = await page.locator('aside').last().innerText();
  log('summary:', t.replace(/\n/g, ' | ').slice(0, 250));
  log('pressed:', await page.locator('main [aria-pressed=true], main [aria-checked=true], main [data-state=on]').allInnerTexts());
};
