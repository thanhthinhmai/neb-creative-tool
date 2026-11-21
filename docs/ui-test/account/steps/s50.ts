// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.reload(); await page.waitForTimeout(2500);
  const m = page.locator('main');

  await m.getByRole('button', { name: 'Restore', exact: true }).first().click();
  await page.waitForTimeout(500);
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  log(await d.innerText());
  await shot('db-restore-confirm');
  await d.getByRole('button', { name: /Restore/ }).last().click();
  for (let i = 0; i < 20; i++) { await page.waitForTimeout(2000); const t = await page.locator('body').innerText().catch(() => ''); if (/restored|Restored|failed|Could not/i.test(t.slice(-600))) break; }
  await shot('db-restored');
  log(page.url(), (await page.locator('body').innerText()).slice(-700));
};
