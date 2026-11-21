// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Back up now' }).click();
  await shot('db-backing');
  await page.waitForTimeout(6000);
  await shot('db-backed');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Last backup'), t.indexOf('Accounts and settings')));
  log((await page.locator('body').innerText()).slice(-200));
};
