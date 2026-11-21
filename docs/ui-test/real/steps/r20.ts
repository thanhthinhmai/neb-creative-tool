// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.locator('textarea').first().fill('This bottle keeps your water cold all day. Grab yours now.');
  await page.getByPlaceholder('Run name').fill('UI test script').catch(() => log('no run name input'));
  log('inputs', await page.locator('main input, main textarea, main select').evaluateAll(s => s.map(x => x.tagName + ':' + (x.placeholder || x.getAttribute('aria-label') || x.name) + '=' + x.value)));
  await page.getByRole('button', { name: /Choose a style/ }).click(); await page.waitForTimeout(1500);
  await shot('vsl-style');
  log((await page.locator('main').innerText()).slice(0, 2500));
};
