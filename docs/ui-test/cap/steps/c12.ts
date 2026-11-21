// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Approve & make videos/ }).click();
  await page.waitForTimeout(3000);
  const dlg = page.locator('[role="dialog"]');
  if (await dlg.count()) { log('dialog:', await dlg.first().innerText()); await shot('c12-dialog'); }
  log((await page.locator('main').innerText()).slice(0, 1200));
  await shot('c12-approved');
};
