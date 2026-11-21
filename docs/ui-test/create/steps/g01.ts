// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'General', exact: true }).or(page.getByRole('tab', { name: 'General' })).or(page.getByRole('link', { name: 'General', exact: true })).first().click();
  await page.waitForTimeout(2500);
  log(page.url(), (await page.locator('main').innerText()).slice(0, 4000));
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => x.getAttribute('aria-label') + '=' + x.value)));
  await shot('settings-general');
};
