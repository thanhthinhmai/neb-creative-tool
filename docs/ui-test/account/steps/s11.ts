// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('tab', { name: 'API keys' }).or(page.getByText('API keys', { exact: true })).first().click();
  await page.waitForTimeout(1500);
  await shot('api-keys');
  log(await page.locator('main').innerText());
  await page.mouse.wheel(0, 900); await page.waitForTimeout(300); await shot('api-keys-2');
  await page.mouse.wheel(0, 900); await page.waitForTimeout(300); await shot('api-keys-3');
};
