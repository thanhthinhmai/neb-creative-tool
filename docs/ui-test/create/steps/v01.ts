// @ts-nocheck
export default async ({ page, shot, log }) => {
  const next = page.getByRole('button', { name: /Next/ });
  log('next disabled empty', await next.isDisabled());
  await page.getByPlaceholder(/Paste a link/).fill('not a url');
  await page.waitForTimeout(500);
  log('next disabled bad', await next.isDisabled());
  await shot('v-badlink');
  if (!(await next.isDisabled())) { await next.click(); await page.waitForTimeout(2500); await shot('v-badlink-next'); log((await page.locator('main').innerText()).slice(0, 1500)); }
};
