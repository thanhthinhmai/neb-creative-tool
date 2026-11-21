// @ts-nocheck
export default async ({ page, shot, log }) => {
  const b = page.locator('main button', { hasText: /Share for review/ });
  log('share buttons', await b.count());
  if (!(await b.count())) { log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 1500)); return; }
  await b.first().click(); await page.waitForTimeout(1500);
  log('link:', await page.getByLabel('Review link').inputValue().catch(() => 'none'));
  log('panel:', (await page.getByLabel('Review link').locator('xpath=ancestor::div[2]').innerText().catch(() => '')).replace(/\s+/g, ' '));
  await shot('static-share');
};
