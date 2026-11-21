// @ts-nocheck
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/static'); await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Clone an ad' }).first().click(); await page.waitForTimeout(1500);
  const files = page.locator('main input[type=file][accept^="image"]');
  log('image inputs', await files.count());
  await files.nth(1).setInputFiles(M + 'static-ref.png').catch(async () => { await files.nth(1).setInputFiles(M + 'frame.jpg'); });
  await page.waitForTimeout(500);
  await files.nth(2).setInputFiles(M + 'product.jpg');
  await page.waitForTimeout(800);
  const clone = page.getByRole('button', { name: /Clone it/ });
  log('clone disabled', await clone.isDisabled());
  await shot('st-clone-form');
  await clone.click();
  await page.waitForTimeout(4000);
  await shot('st-clone-started');
  for (let i = 0; i < 30; i++) {
    const t = await page.locator('main').innerText();
    if (!/queued|Cloning|Reading|working|Designing/i.test(t)) break;
    await page.waitForTimeout(4000);
  }
  await shot('st-clone-done');
  log(page.url(), (await page.locator('main').innerText()).slice(0, 1500));
};
