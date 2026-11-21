// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByLabel('Tries per frame or clip').fill('2');
  await page.getByLabel('QC agent generations per shot').fill('0');
  await page.getByRole('button', { name: 'Save limits' }).click(); await page.waitForTimeout(2000);
  log('toast', await page.locator('[role=status], [role=alert]').allInnerTexts());
  await page.reload(); await page.waitForTimeout(3000);
  log('after reload', await page.getByLabel('Tries per frame or clip').inputValue(), await page.getByLabel('QC agent generations per shot').inputValue(), await page.getByLabel('Auto-fix budget per video (credits)').inputValue());
  await page.getByText('Limits', { exact: true }).scrollIntoViewIfNeeded(); await shot('qc-limits-changed');
};
