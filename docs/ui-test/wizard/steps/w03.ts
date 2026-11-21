// @ts-nocheck
export default async ({ page, shot, log }) => {
  if (await page.locator('#server').isVisible()) await page.getByRole('button', { name: 'Back' }).locator('visible=true').click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /team's server\s*It keeps/ }).click();
  await page.waitForTimeout(800);
  await shot('host');
  log(await page.locator('body').innerText());
  await page.mouse.wheel(0, 600); await page.waitForTimeout(300);
  await shot('host-lower');
  log('lan checked:', await page.locator('#lan').isChecked());
};
