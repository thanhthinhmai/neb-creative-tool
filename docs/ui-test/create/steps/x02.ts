// @ts-nocheck
export default async ({ page, shot, log }) => {
  // summary of a clone with 3 of 4 shots skipped
  await page.goto('http://127.0.0.1:3211/create?project=f5f7049b-fec1-4041-a22b-8ed023e919e7'); await page.waitForTimeout(3500);
  const t = await page.locator('aside').last().innerText();
  log('summary:', t.replace(/\n/g, ' | ').slice(0, 300));
  await shot('x-summary');
  // editor download name
  await page.goto('http://127.0.0.1:3211/editor/ef2a11c6-df82-4cdf-a03a-42ea7ec86251'); await page.waitForTimeout(5000);
  log('download attr:', await page.locator('a').filter({ hasText: /Export MP4/ }).getAttribute('download'));
  // static hint
  await page.goto('http://127.0.0.1:3211/static'); await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Clone an ad' }).first().click(); await page.waitForTimeout(1000);
  const hint = async () => (await page.getByRole('button', { name: /Clone it/ }).locator('..').innerText()).replace(/\n/g, ' | ');
  log('hint empty:', await hint());
  const files = page.locator('main input[type=file][accept^="image"]');
  await files.nth(1).setInputFiles('C:/Users/APC/AppData/Local/Temp/ct-media/frame.jpg'); await page.waitForTimeout(300);
  log('hint ref:', await hint());
  await files.nth(2).setInputFiles('C:/Users/APC/AppData/Local/Temp/ct-media/product.jpg'); await page.waitForTimeout(300);
  log('hint photos:', await hint());
  await page.getByRole('button', { name: /Clone it/ }).scrollIntoViewIfNeeded();
  await shot('x-static-hint');
  await page.getByPlaceholder('Product name').fill('X'); await page.waitForTimeout(300);
  log('hint name:', await hint());
};
