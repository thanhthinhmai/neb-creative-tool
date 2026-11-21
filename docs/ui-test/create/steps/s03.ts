// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/accounts');
  await page.waitForTimeout(4000);
  const t = await page.locator('main').innerText();
  log(t.slice(0, 4000));
  await shot('accounts');
  const k = page.getByText(/API keys/i).first();
  await k.click().catch(() => {});
  await page.waitForTimeout(2000);
  log('----', (await page.locator('main').innerText()).slice(0, 4000));
  await shot('apikeys');
};
