// @ts-nocheck
export default async ({ page, shot, log }) => {
  const dlg = () => page.locator('[role=dialog], [role=alertdialog]').last();
  await page.getByRole('menuitem', { name: 'Reset password' }).click();
  await page.waitForTimeout(500);
  await shot('reset-pw');
  log('reset dialog:', await dlg().innerText().catch(() => (page.locator('main').innerText())));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const menuBtn = page.getByRole('button', { name: /uitest-member/ }).last();
  await menuBtn.click();
  await page.getByRole('menuitem', { name: 'Turn off' }).click();
  await page.waitForTimeout(500);
  if (await dlg().count()) { log('off dialog', await dlg().innerText()); await dlg().getByRole('button').last().click(); }
  await page.waitForTimeout(1200);
  log((await page.locator('main').innerText()).split('Actions')[1]);
  await menuBtn.click();
  log('menu now', await page.locator('[role=menu]').innerText());
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.waitForTimeout(500);
  log('remove dialog', await dlg().innerText());
  await dlg().getByRole('button', { name: 'Remove' }).click();
  await page.waitForTimeout(1500);
  await shot('member-removed');
  log((await page.locator('main').innerText()).split('Actions')[1]);
};
