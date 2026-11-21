// @ts-nocheck
export default async ({ page, shot, log }) => {
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  await d.locator('input').fill('RESTORE');
  await d.getByRole('button', { name: 'Restore' }).last().click();
  for (let i = 0; i < 30; i++) { await page.waitForTimeout(2000); if (!(await d.count()) || /Restoring/.test(await d.innerText().catch(() => ''))===false) break; }
  await page.waitForTimeout(1500);
  await shot('db-restored');
  log(page.url(), (await page.locator('body').innerText()).slice(-900));
};
