// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Choose a voice/ }).click(); await page.waitForTimeout(1500);
  await shot('vsl-voice');
  log((await page.locator('main').innerText()).slice(0, 1500));
  await page.getByRole('button', { name: /Visual brief|brief →/ }).first().click(); await page.waitForTimeout(1500);
  await shot('vsl-brief');
  log('---', (await page.locator('main').innerText()).slice(0, 3500));
};
