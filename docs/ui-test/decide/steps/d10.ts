// @ts-nocheck
export default async ({ page, shot, log }) => {
  const dl = page.waitForEvent('download', { timeout: 90000 }).catch(e => 'none');
  await page.getByRole('button', { name: 'Export all sizes' }).click();
  await dl;
  await page.waitForTimeout(2000);
  const b = page.locator('main button', { hasText: /Share/ });
  log('share buttons', await b.allInnerTexts());
  if (!(await b.count())) { log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 600)); return; }
  await b.first().click(); await page.waitForTimeout(1500);
  log('link:', await page.getByLabel('Review link').inputValue().catch(() => 'none'));
  log('panel:', (await page.getByLabel('Review link').locator('xpath=ancestor::div[2]').innerText().catch(() => '')).replace(/\s+/g, ' '));
  await shot('static-share-public');
};
