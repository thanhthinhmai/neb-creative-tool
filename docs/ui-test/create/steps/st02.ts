// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'Clone an ad' }).first().click(); await page.waitForTimeout(2000);
  log(page.url(), (await page.locator('main').innerText()).slice(0, 3000));
  log('inputs', await page.locator('main input, main textarea, main select').evaluateAll(s => s.map(x => x.tagName + ':' + x.type + ':' + (x.placeholder || x.getAttribute('aria-label') || x.accept))));
  await shot('static-clone');
};
