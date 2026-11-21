// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Connect to the team/ }).click();
  await page.waitForTimeout(500);
  await shot('client');
  log(await page.locator('body').innerText());
  log('connect enabled before test:', await page.locator('#connect').isEnabled());
  await page.locator('#server').fill('not a url');
  await page.locator('#test').click();
  await page.waitForTimeout(3000);
  await shot('client-bad');
  log(await page.locator('body').innerText());
  await page.locator('#server').fill('http://127.0.0.1:3999');
  await page.locator('#test').click();
  await page.waitForTimeout(6000);
  await shot('client-noanswer');
  log(await page.locator('body').innerText());
  log('connect enabled:', await page.locator('#connect').isEnabled());
  await page.getByRole('button', { name: 'Back' }).locator('visible=true').click();
  await page.waitForTimeout(400);
};
