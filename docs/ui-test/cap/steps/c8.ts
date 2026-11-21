// @ts-nocheck
export default async ({ page, shot, log }) => {
  for (let i = 0; i < 2; i++) { await page.getByRole('button', { name: /^Next/ }).last().click(); await page.waitForTimeout(2500); }
  const box = page.getByText('Video model', { exact: true }).locator('xpath=following::button[1]');
  await box.click(); await page.waitForTimeout(1000);
  const opts = await page.locator('[role="option"]').allInnerTexts();
  log(opts.map((o) => o.replace(/\s+/g, ' ')).join('\n'));
  await page.locator('[role="option"]').filter({ hasText: /^fal/ }).first().click();
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).slice(0, 2500));
  await shot('c8-fal');
};
