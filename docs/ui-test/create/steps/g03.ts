// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.locator('main select[aria-label="Video clips (default)"]').selectOption('fal');
  await page.waitForTimeout(2000);
  await page.locator('main select[aria-label="Planner, analysis, QC"]').selectOption('auto');
  await page.waitForTimeout(2000);
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => x.getAttribute('aria-label') + '=' + x.value)));
  await shot('general-set');
};
