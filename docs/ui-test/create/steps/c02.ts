// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.getByText('Short reel, on-screen text', { exact: false }).click();
  await page.locator('main input[type=file][accept^="video"]').setInputFiles(M + 'clip6.mp4');
  await page.waitForTimeout(4000);
  log((await page.locator('main').innerText()).match(/SUMMARY[\s\S]*/)?.[0].replace(/\s+/g, ' '));
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2000);
  const next = page.getByRole('button', { name: /Analyse the video|Next/ });
  await page.getByPlaceholder('Custom Hockey Jersey').fill('UI Autopilot Bottle');
  await page.locator('input[type=file][accept^="image"]').setInputFiles([M + 'product.jpg']);
  await page.waitForTimeout(800);
  await page.locator('textarea').first().fill('Blue stainless steel bottle, 750 ml\nBlack screw cap');
  await shot('C-step2');
  await next.click();
  await page.getByText(/shots kept/).waitFor({ timeout: 180000 }).catch(() => log('no shots kept text'));
  await shot('C-shotplan');
  log((await page.locator('main').innerText()).slice(0, 1500));
};
