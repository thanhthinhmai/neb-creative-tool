// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=qc'); await page.waitForTimeout(3000);
  await page.getByLabel('Tries per frame or clip').fill('5');
  await page.getByLabel('QC agent generations per shot').fill('3');
  await page.getByRole('button', { name: 'Save limits' }).click(); await page.waitForTimeout(2000);
  await page.reload(); await page.waitForTimeout(3000);
  log('nums', await page.locator('main input[type=number], main input[inputmode]').evaluateAll(s => s.map(x => (x.getAttribute('aria-label') || x.closest('label, div')?.innerText?.split('\n')[0]) + '=' + x.value)));
  log('checks', await page.locator('main input[type=checkbox]').evaluateAll(s => s.map(x => x.checked).join(',')));
  await page.getByText('Limits', { exact: true }).scrollIntoViewIfNeeded(); await shot('qc-limits-restored');
  await page.goto('http://127.0.0.1:3210/settings?tab=general'); await page.waitForTimeout(2500);
  log('general', await page.locator('main select').evaluateAll(s => s.map(x => (x.getAttribute('aria-label')) + '=' + x.value)));
};
