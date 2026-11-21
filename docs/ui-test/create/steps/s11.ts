// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Choose a voice/ }).click(); await page.waitForTimeout(1500);
  await shot('s-voice');
  log((await page.locator('main').innerText()).slice(0, 2000));
  await page.getByRole('button', { name: /Visual brief|brief →/ }).first().click(); await page.waitForTimeout(1500);
  await shot('s-brief');
  log('---', (await page.locator('main').innerText()).slice(0, 3000));
};
